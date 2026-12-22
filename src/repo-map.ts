/**
 * The repo map: what NightTrace knows about the target repository before the first job of a night.
 *
 * It is made by code, not by a model, from two things the repository itself states: package.json and the list of
 * files git tracks. It is saved once per night as runs/<night>/repo-map.json, and a restart keeps it.
 *
 * What it holds:
 *   - the project: its name, language, the Node it supports, how its tests run and with which tool
 *   - its folders: how many code files and test files each has, and how many NightTrace may change (src/scope.ts)
 *   - its test files, so a job can be told which tests are named after the file it changes
 *
 * What it is for: the Fixer's prompt gets a short "About this repository" part (mapLines). Tirion then knows how the
 * tests run and which test files belong to the file of the job, instead of finding that out again in every job.
 *
 * What it is not: an understanding of what the code does. A test is matched to a file by its name only.
 * NIGHT_REPO_MAP=off leaves the map out.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appendLog } from "./log.js";
import { runCommand, type RunResult } from "./run.js";
import { isInScope } from "./scope.js";
import { findGit } from "./tools.js";

export const MAP_FILE = "repo-map.json";
const NL = String.fromCharCode(10);
const CODE_ENDINGS = [".js", ".mjs", ".cjs", ".ts", ".mts", ".cts", ".jsx", ".tsx"];
/** Test tools, in the order they are looked for in the test command and then in the packages. */
const TEST_TOOLS = ["mocha", "jest", "vitest", "ava", "tap", "jasmine"];
const LIST_TIMEOUT_MS = 60000;
const MAX_TESTS_NAMED = 3;

export interface Folder {
	name: string;
	code: number;
	tests: number;
	/** Code and test files NightTrace may change. */
	mayChange: number;
}

export interface RepoMap {
	name: string;
	description: string;
	language: string;
	/** The Node range the project supports, or "" when it names none. */
	node: string;
	testCommand: string;
	testTool: string;
	dependencies: number;
	devDependencies: number;
	codeFiles: number;
	testFiles: number;
	mayChange: number;
	folders: Folder[];
	/** Every test file, for mapLines. */
	tests: string[];
}

export type MapRun = (prog: string, args: string[], opts: { cwd: string; timeout: number }) => Promise<RunResult>;

export function mapOn(setting: string | undefined = process.env.NIGHT_REPO_MAP): boolean {
	return (setting ?? "on").trim().toLowerCase() !== "off";
}

export function isCode(file: string): boolean {
	return CODE_ENDINGS.some((ending) => file.endsWith(ending));
}

/** True for a code file in a test folder, or one named like a test (x.test.js, x.spec.ts). */
export function isTest(file: string): boolean {
	if (!isCode(file)) return false;
	const parts = file.split("/");
	const name = parts.at(-1) ?? "";
	return parts.slice(0, -1).some((dir) => ["test", "tests", "__tests__", "spec"].includes(dir)) || name.includes(".test.") || name.includes(".spec.");
}

/** A file's name without its folders and without anything from the first dot: "lib/a/logger.test.js" gives "logger". */
export function stem(file: string): string {
	return (file.split("/").at(-1) ?? "").split(".")[0].toLowerCase();
}

/** The tool the tests run with: named in the test command, or else among the packages. */
export function testTool(testCommand: string, packages: string[]): string {
	if (testCommand.includes("node --test") || testCommand.includes("node:test")) return "node:test";
	return TEST_TOOLS.find((tool) => testCommand.includes(tool)) ?? TEST_TOOLS.find((tool) => packages.includes(tool)) ?? "unknown";
}

/** The map of a repository from its package.json text and the files git tracks. */
export function buildRepoMap(packageJson: string, files: string[]): RepoMap {
	let pkg: { name?: string; description?: string; engines?: { node?: string }; scripts?: Record<string, string>; dependencies?: Record<string, string>; devDependencies?: Record<string, string> } = {};
	try {
		pkg = JSON.parse(packageJson);
	} catch {
		// a package.json that cannot be read gives a map of the files only
	}
	const code = files.filter(isCode);
	const tests = code.filter(isTest);
	const folders = new Map<string, Folder>();
	for (const file of code) {
		const name = file.includes("/") ? file.split("/")[0] : ".";
		const folder = folders.get(name) ?? { name, code: 0, tests: 0, mayChange: 0 };
		if (isTest(file)) folder.tests += 1;
		else folder.code += 1;
		if (isInScope(file)) folder.mayChange += 1;
		folders.set(name, folder);
	}
	const testCommand = pkg.scripts?.test ?? "";
	const packages = [...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {})];
	return {
		name: pkg.name ?? "",
		description: pkg.description ?? "",
		language: code.filter((file) => file.includes(".ts") || file.includes(".mts") || file.includes(".cts")).length * 2 > code.length ? "TypeScript" : "JavaScript",
		node: pkg.engines?.node ?? "",
		testCommand,
		testTool: testTool(testCommand, packages),
		dependencies: Object.keys(pkg.dependencies ?? {}).length,
		devDependencies: Object.keys(pkg.devDependencies ?? {}).length,
		codeFiles: code.length - tests.length,
		testFiles: tests.length,
		mayChange: code.filter((file) => isInScope(file)).length,
		folders: [...folders.values()].sort((a, b) => b.code + b.tests - (a.code + a.tests) || a.name.localeCompare(b.name)),
		tests,
	};
}

/** The map in one line, for the night log. */
export function mapSummary(map: RepoMap): string {
	return `repo map: ${map.name || "a project without a name"}, ${map.language}${map.node ? `, Node ${map.node}` : ""}, tests run with ${map.testTool}; ${map.codeFiles} code file(s) and ${map.testFiles} test file(s) in ${map.folders.length} folder(s), ${map.mayChange} of them NightTrace may change`;
}

export function readMap(nightDir: string): RepoMap | undefined {
	try {
		const map = JSON.parse(readFileSync(join(nightDir, MAP_FILE), "utf8")) as RepoMap;
		return Array.isArray(map.tests) && Array.isArray(map.folders) ? map : undefined;
	} catch {
		return undefined;
	}
}

/** Makes the map before the first job of a night. A night that already has one keeps it. It never stops a night. */
export async function mapBeforeNight(nightDir: string, target: string, run: MapRun = runCommand, git: string | undefined = findGit(), setting: string | undefined = process.env.NIGHT_REPO_MAP): Promise<RepoMap | undefined> {
	if (!mapOn(setting)) return undefined;
	const kept = readMap(nightDir);
	if (kept) return kept;
	if (!git) {
		await appendLog("NightTrace", "repo map: left out, no git program was found");
		return undefined;
	}
	const listed = await run(git, ["ls-files"], { cwd: target, timeout: LIST_TIMEOUT_MS });
	const files = listed.stdout.split(NL).map((line) => line.trim()).filter((line) => line !== "");
	if (listed.exitCode !== 0 || files.length === 0) {
		await appendLog("NightTrace", `repo map: left out, git could not list the files (exit code ${listed.exitCode})`);
		return undefined;
	}
	const packageFile = join(target, "package.json");
	const map = buildRepoMap(existsSync(packageFile) ? readFileSync(packageFile, "utf8") : "", files);
	mkdirSync(nightDir, { recursive: true });
	writeFileSync(join(nightDir, MAP_FILE), JSON.stringify(map, null, 2) + NL);
	await appendLog("NightTrace", mapSummary(map));
	return map;
}

/** The test files named after a file: "lib/winston/logger.js" gives "test/unit/winston/logger.test.js". */
export function testsFor(map: RepoMap, file: string): string[] {
	const wanted = stem(file);
	return wanted === "" ? [] : map.tests.filter((test) => test !== file && stem(test) === wanted);
}

/** The "About this repository" part of the Fixer's prompt for a job on these files. Empty when the night has no map. */
export function mapLines(nightDir: string, files: string[]): string[] {
	const map = readMap(nightDir);
	if (!map) return [];
	const lines = ["", "About this repository (from NightTrace's map of it, made before the night):", `- ${map.name || "The project"} is written in ${map.language}${map.node ? ` and supports Node ${map.node}` : ""}`];
	if (map.testCommand) lines.push(`- Its tests run with ${map.testTool}: npm test runs "${map.testCommand}"`);
	for (const file of files.filter((name) => !isTest(name))) {
		const tests = testsFor(map, file);
		lines.push(tests.length > 0
			? `- Tests named after ${file}: ${tests.slice(0, MAX_TESTS_NAMED).join(", ")}${tests.length > MAX_TESTS_NAMED ? ` and ${tests.length - MAX_TESTS_NAMED} more` : ""}`
			: `- No test file is named after ${file}: look for the tests that use it before you change it`);
	}
	return lines;
}
