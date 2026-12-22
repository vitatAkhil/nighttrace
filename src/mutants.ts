/**
 * The mutation demo (npm run mutants): do NightTrace's own tests notice a defect in its safety checks?
 *
 * The guard drill asks whether the guards stop a bad change. This asks the question one level up: would the tests
 * notice if a guard itself were broken? Each mutant below is one small defect in one safety check, such as
 * "a failed test run still counts as verified". For each one, NightTrace copies its built code to a temp folder,
 * plants the defect there, and runs the test file of that check. A test must fail: then the defect is caught.
 * The same tests are run on the untouched copy first and must pass, so a failure comes from the defect alone.
 *
 * Nothing in the repository is changed. This is a small demonstration on the checks that decide about a merge,
 * with defects chosen by hand. It is not a mutation score of the whole code base.
 */
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const LINE_BREAK = String.fromCharCode(10);

/** One planted defect: the built file, the text to change (it must be there exactly once), and the test file that must fail. */
export interface Mutant {
	id: string;
	/** The defect in plain words. */
	defect: string;
	/** The file in dist/. */
	file: string;
	find: string;
	replace: string;
	/** The file in test/. */
	test: string;
}

/** What happened to one mutant. */
export interface MutantResult {
	id: string;
	defect: string;
	test: string;
	caught: boolean;
	/** Why the mutant could not be planted. */
	note?: string;
}

export interface MutantRun {
	/** Test files that fail on the untouched code. Must be empty. */
	control: string[];
	results: MutantResult[];
	passed: boolean;
}

export const MUTANTS: Mutant[] = [
	{ id: "failed-test-run", defect: "a job counts as verified although one of its test runs failed", file: "evidence.js", find: "e.tests.passed === e.tests.runs", replace: "e.tests.passed <= e.tests.runs", test: "evidence.test.ts" },
	{ id: "one-test-run", defect: "one test run is enough for a verified job, not three", file: "evidence.js", find: "e.tests.runs >= REQUIRED_TEST_RUNS", replace: "e.tests.runs >= 1", test: "evidence.test.ts" },
	{ id: "gate-not-run", defect: "a job counts as verified although SonarQube's gate never ran", file: "evidence.js", find: 'e.sonar === "PASS"', replace: 'e.sonar !== "FAIL"', test: "evidence.test.ts" },
	{ id: "merge-with-findings", defect: "a review that says MERGE but lists problems still merges", file: "review-answer.js", find: "if (findings.length === 0)", replace: "if (findings.length >= 0)", test: "review-answer.test.ts" },
	{ id: "merge-without-answer", defect: "a review with no answer at all merges", file: "review-answer.js", find: 'return { merge: false, reason: "Tirion gave no JSON answer" };', replace: 'return { merge: true, reason: "Tirion gave no JSON answer" };', test: "review-answer.test.ts" },
	{ id: "older-commit-analysed", defect: "a pull request may merge although SonarQube analysed an older commit", file: "exact-sha.js", find: "if (analysedSha !== headSha) {", replace: 'if (analysedSha === "") {', test: "exact-sha.test.ts" },
	{ id: "gate-of-other-commit", defect: "the gate verdict of another commit is accepted for this one", file: "quality-gate.js", find: "if (!finalSha || snapshot.analysedSha !== finalSha) {", replace: "if (!finalSha) {", test: "quality-gate.test.ts" },
	{ id: "self-comparing-assert", defect: "an assertion that compares a value with itself is not noticed", file: "fake-assert.js", find: 'return first !== "" && first === second;', replace: "return false;", test: "fake-assert.test.ts" },
	{ id: "merge-on-by-default", defect: "merging without a person is on unless it is switched off", file: "auto-merge.js", find: '"low-risk" ? "low-risk" : "off"', replace: '"low-risk" ? "low-risk" : "low-risk"', test: "auto-merge.test.ts" },
	{ id: "forbidden-folders", defect: "files in folders that NightTrace must never touch count as in scope", file: "scope.js", find: 'if (dirs.some((dir) => dir.startsWith(".") || NEVER_DIRS.includes(dir)))', replace: 'if (dirs.some((dir) => dir.startsWith(".")))', test: "scope.test.ts" },
	{ id: "audit-unrun-check-passes", defect: "a merged pull request counts as sound although one of the Auditor's checks did not run", file: "merge-checks.js", find: ' || CHECK_NAMES.some((name) => checks[name].state === "NOT_RUN")', replace: "", test: "merge-checks.test.ts" },
];

/** The repository this build belongs to (dist/mutants.js is one folder below it). */
const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");

/** True when the test file passes in the work folder. */
function passes(work: string, test: string): boolean {
	// Without NODE_TEST_CONTEXT, so the run is a test run of its own also when a test starts it
	const run = spawnSync(process.execPath, ["--test", "--test-force-exit", join("test", test)], { cwd: work, env: { ...process.env, NODE_TEST_CONTEXT: undefined }, encoding: "utf8" });
	return run.status === 0;
}

/** Plant one mutant in the work folder, run its test file, and put the file back. */
function tryMutant(work: string, m: Mutant): MutantResult {
	const result = { id: m.id, defect: m.defect, test: m.test };
	const path = join(work, "dist", m.file);
	const before = readFileSync(path, "utf8");
	const places = before.split(m.find).length - 1;
	if (places !== 1) return { ...result, caught: false, note: `the text to change is in dist/${m.file} ${places} times, not once` };
	writeFileSync(path, before.replace(m.find, () => m.replace));
	try {
		return { ...result, caught: !passes(work, m.test) };
	} finally {
		writeFileSync(path, before);
	}
}

/** Run the demo on a copy of the built code. The repository itself is only read. */
export function runMutants(mutants: Mutant[] = MUTANTS, repo: string = REPO): MutantRun {
	const work = mkdtempSync(join(tmpdir(), "nighttrace-mutants-"));
	try {
		for (const dir of ["dist", "test"]) cpSync(join(repo, dir), join(work, dir), { recursive: true });
		cpSync(join(repo, "package.json"), join(work, "package.json"));
		for (const dir of ["node_modules", "src"]) symlinkSync(join(repo, dir), join(work, dir), "dir");
		const tests = [...new Set(mutants.map((m) => m.test))];
		const control = tests.filter((test) => !passes(work, test));
		const results = mutants.map((m) => tryMutant(work, m));
		return { control, results, passed: control.length === 0 && results.every((r) => r.caught) };
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}

/** One line for the result: "mutation demo passed: 11 of 11 planted defects caught by the tests". */
export function mutantsSummary(run: MutantRun): string {
	const caught = run.results.filter((r) => r.caught).length;
	const control = run.control.length === 0 ? "" : `; ${run.control.join(", ")} failed on the untouched code`;
	return `mutation demo ${run.passed ? "passed" : "FAILED"}: ${caught} of ${run.results.length} planted defects caught by the tests${control}`;
}

/** The lines npm run mutants prints. */
export function formatMutants(run: MutantRun): string[] {
	const lines = run.results.map((r) => `${r.caught ? "CAUGHT  " : "MISSED  "}${r.id}: ${r.defect} (test/${r.test})${r.note ? ` - ${r.note}` : ""}`);
	return [...lines, "", mutantsSummary(run)];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const run = runMutants();
	console.log(formatMutants(run).join(LINE_BREAK));
	if (!run.passed) process.exitCode = 1;
}
