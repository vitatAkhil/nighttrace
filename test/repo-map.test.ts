/**
 * The repo map (src/repo-map.ts): what NightTrace knows about the target repository before the first job.
 *   - the map is built from package.json and the files git tracks: language, Node, test tool, folders, scope
 *   - it is saved once per night, a restart keeps it, and it never stops a night
 *   - the Fixer's prompt names how the tests run and which test files are named after the file of the job
 *   - a night without a map gets no such part in the prompt
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "nighttrace-repo-map-"));
process.env.NIGHTTRACE_RUNS_DIR = join(root, "log");
const { buildRepoMap, isTest, MAP_FILE, mapBeforeNight, mapLines, mapOn, mapSummary, readMap, stem, testsFor, testTool } = await import("../dist/repo-map.js");
const { buildTirionPrompt } = await import("../dist/agents/jobs.js");

const NL = String.fromCharCode(10);
const log = () => readFileSync(join(root, "log", "night-shift.log"), "utf8");
const FILES = ["package.json", "README.md", ".github/workflows/ci.yml", "lib/winston.js", "lib/winston/logger.js", "lib/winston/transports/file.js", "test/unit/winston/logger.test.js", "test/unit/winston/transports/file.test.js", "test/helpers/index.js", "examples/quick-start.js", "index.d.ts", "jest.config.js"];
const PACKAGE = JSON.stringify({ name: "winston", description: "A logger for just about everything.", engines: { node: ">= 12.0.0" }, scripts: { test: "rimraf test/fixtures/logs/* && jest" }, dependencies: { async: "^3.2.3", logform: "^2.7.0" }, devDependencies: { jest: "^29.7.0", mocha: "^10.0.0", rimraf: "^3.0.2" } });
/** A git that lists these files. It keeps what it was asked. */
const git = (files: string[], calls: string[][] = [], exitCode = 0) => async (prog: string, args: string[]) => {
	calls.push([prog, ...args]);
	return { exitCode, stdout: files.join(NL) + NL, stderr: "" };
};

test("repo map: the map is built from package.json and the files git tracks", () => {
	const map = buildRepoMap(PACKAGE, FILES);
	assert.deepEqual({ ...map, folders: undefined, tests: undefined }, { name: "winston", description: "A logger for just about everything.", language: "JavaScript", node: ">= 12.0.0", testCommand: "rimraf test/fixtures/logs/* && jest", testTool: "jest", dependencies: 2, devDependencies: 3, codeFiles: 6, testFiles: 3, mayChange: 7, folders: undefined, tests: undefined });
	assert.deepEqual(map.folders, [{ name: "lib", code: 3, tests: 0, mayChange: 3 }, { name: "test", code: 0, tests: 3, mayChange: 3 }, { name: ".", code: 2, tests: 0, mayChange: 0 }, { name: "examples", code: 1, tests: 0, mayChange: 1 }]);
	assert.deepEqual(map.tests, ["test/unit/winston/logger.test.js", "test/unit/winston/transports/file.test.js", "test/helpers/index.js"]);
	assert.equal(mapSummary(map), "repo map: winston, JavaScript, Node >= 12.0.0, tests run with jest; 6 code file(s) and 3 test file(s) in 4 folder(s), 7 of them NightTrace may change");

	assert.equal(buildRepoMap("", ["src/a.ts", "src/b.ts", "src/a.spec.ts", "gulpfile.js"]).language, "TypeScript");
	const bare = buildRepoMap("not JSON", ["a.js"]);
	assert.deepEqual([bare.name, bare.testTool, bare.node, bare.codeFiles], ["", "unknown", "", 1]);
	assert.equal(mapSummary(bare).startsWith("repo map: a project without a name, JavaScript, tests run with unknown;"), true);
});

test("repo map: test files, test tools and names are told apart", () => {
	for (const file of ["test/a.js", "src/__tests__/a.ts", "lib/a.test.mjs", "lib/a.spec.tsx"]) assert.equal(isTest(file), true, file);
	for (const file of ["lib/a.js", "test/fixtures/data.json", "lib/contest.js", "README.md"]) assert.equal(isTest(file), false, file);
	assert.equal(stem("lib/winston/Logger.test.js"), "logger");
	assert.equal(testTool("mocha test/**/*.js", ["jest"]), "mocha");
	assert.equal(testTool("npm run unit", ["chai", "vitest"]), "vitest");
	assert.equal(testTool("node --test test/*.test.ts", []), "node:test");
	assert.equal(testTool("", []), "unknown");
	assert.equal(mapOn(undefined), true);
	assert.equal(mapOn(" OFF "), false);
});

test("repo map: it is saved once per night, a restart keeps it, and it never stops a night", async () => {
	const target = join(root, "target");
	mkdirSync(target, { recursive: true });
	writeFileSync(join(target, "package.json"), PACKAGE);
	const night = join(root, "night-a");
	const calls: string[][] = [];
	const map = await mapBeforeNight(night, target, git(FILES, calls), "/usr/bin/git", "on");
	assert.equal(map?.name, "winston");
	assert.deepEqual(calls, [["/usr/bin/git", "ls-files"]]);
	assert.deepEqual(readMap(night), map);
	assert.ok(log().includes("NightTrace, repo map: winston, JavaScript, Node >= 12.0.0, tests run with jest;"));

	// After a kill the night starts again: the map of the first start is kept, and git is not asked again
	assert.deepEqual(await mapBeforeNight(night, target, git(["other.js"], calls), "/usr/bin/git", "on"), map);
	assert.equal(calls.length, 1);

	assert.equal(await mapBeforeNight(join(root, "night-off"), target, git(FILES, calls), "/usr/bin/git", "off"), undefined);
	assert.equal(await mapBeforeNight(join(root, "night-nogit"), target, git(FILES, calls), "", "on"), undefined);
	assert.equal(await mapBeforeNight(join(root, "night-failed"), target, git([], calls, 128), "/usr/bin/git", "on"), undefined);
	for (const name of ["night-off", "night-nogit", "night-failed"]) assert.equal(existsSync(join(root, name, MAP_FILE)), false, name);
	assert.ok(log().includes("repo map: left out, no git program was found"));
	assert.ok(log().includes("repo map: left out, git could not list the files (exit code 128)"));

	// A folder without a package.json still gets a map of its files
	assert.equal((await mapBeforeNight(join(root, "night-bare"), join(root, "no-such-target"), git(["lib/a.js"]), "/usr/bin/git", "on"))?.codeFiles, 1);
	// A map file that is not a map is not read as one
	writeFileSync(join(root, "night-bare", MAP_FILE), JSON.stringify({ name: "x" }));
	assert.equal(readMap(join(root, "night-bare")), undefined);
});

test("repo map: the Fixer's prompt names how the tests run and the tests named after the file of the job", () => {
	const night = join(root, "night-a");
	const map = readMap(night);
	assert.deepEqual(testsFor(map, "lib/winston/logger.js"), ["test/unit/winston/logger.test.js"]);
	assert.deepEqual(testsFor(map, "lib/winston.js"), []);
	assert.deepEqual(testsFor(map, "test/unit/winston/logger.test.js"), []);
	assert.deepEqual(mapLines(night, ["lib/winston/logger.js", "lib/winston.js", "test/helpers/index.js"]), [
		"",
		"About this repository (from NightTrace's map of it, made before the night):",
		"- winston is written in JavaScript and supports Node >= 12.0.0",
		`- Its tests run with jest: npm test runs "rimraf test/fixtures/logs/* && jest"`,
		"- Tests named after lib/winston/logger.js: test/unit/winston/logger.test.js",
		"- No test file is named after lib/winston.js: look for the tests that use it before you change it",
	]);
	const many = { ...map, tests: ["test/a/file.test.js", "test/b/file.test.js", "test/c/file.spec.js", "test/d/file.test.js", "test/e/file.test.js"] };
	writeFileSync(join(root, "night-many.json"), JSON.stringify(many));
	assert.equal(testsFor(many, "lib/file.js").length, 5);

	mkdirSync(join(night, "jobs"), { recursive: true });
	writeFileSync(join(night, "jobs", "pkg-debug.json"), JSON.stringify({ id: "pkg-debug", kind: "package-update", title: "Update debug", instructions: "Fix what breaks.", files: ["lib/winston/logger.js"] }));
	const prompt = buildTirionPrompt("pkg-debug", night, "/tmp/target");
	const about = prompt.indexOf("About this repository");
	assert.ok(about > prompt.indexOf("Working directory: /tmp/target") && about < prompt.indexOf("Instructions:"));
	assert.ok(prompt.includes("- Tests named after lib/winston/logger.js: test/unit/winston/logger.test.js"));

	// A night without a map: the prompt has no such part
	const plain = join(root, "night-plain");
	mkdirSync(join(plain, "jobs"), { recursive: true });
	writeFileSync(join(plain, "jobs", "pkg-debug.json"), JSON.stringify({ id: "pkg-debug", kind: "package-update", title: "Update debug", instructions: "Fix what breaks." }));
	assert.deepEqual(mapLines(plain, ["lib/a.js"]), []);
	assert.equal(buildTirionPrompt("pkg-debug", plain, "/tmp/target").includes("About this repository"), false);
	rmSync(root, { recursive: true, force: true });
});
