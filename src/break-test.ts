/**
 * The break test: would the tests notice if this file were completely broken?
 *
 * "The tests passed" is the evidence behind every merge. It is worth nothing for a file no test ever loads. In night 3
 * three scripts on the winston fork were changed wrongly and the tests passed, because no test refers to them.
 *
 * So for each code file a merge changed (at most three), in a throwaway copy of the repository at the merge commit:
 * one line that throws is put at the top of the file, the tests run, and the file is put back.
 *   - the tests fail:        PASS, the tests reach this file
 *   - the tests still pass:  FAIL, passing tests say nothing about this file
 *
 * What a PASS does not show: that the tests check the changed line. It shows only that they load the file.
 *
 * When the merge commit needs other packages than the checkout has, the same change is tested at the checkout's own
 * commit instead, but only while every line the merge added is still in the code.
 *
 * It never touches the fork's own checkout, and every way it cannot run is NOT_RUN, never a pass: no copy, other
 * packages than the checkout has, tests that already fail, or a run over the time limit.
 */
import { existsSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hunksOf } from "./lessons.js";
import { notRun, type CheckResult } from "./merge-checks.js";
import { runCommand, runRepoCommand, type RunResult } from "./run.js";
import { findNpm } from "./tools.js";

const NL = String.fromCharCode(10);
export const BREAK_LINE = 'throw new Error("nighttrace break test");';
export const MAX_BREAK_FILES = 3;
/** One run of the tests may take this long. */
export const TEST_LIMIT_MS = 10 * 60 * 1000;
const CODE = /[.](c|m)?(j|t)sx?$/;

export interface BreakDeps {
	/** The fork's checkout. Only read; the work happens in a copy. */
	target: string;
	/** Where the throwaway copy is made. */
	tree: string;
	git: string;
	run?: typeof runCommand;
	/** Runs the project's tests in a folder. */
	runTests?: (cwd: string) => Promise<RunResult>;
	limitMs?: number;
	clock?: () => number;
}

/** The code files a diff changes and leaves in place, at most three. */
export function codeFilesOf(diff: string): string[] {
	const files = new Set(hunksOf(diff).filter((hunk) => hunk.added.length > 0).map((hunk) => hunk.file));
	return [...files].filter((file) => CODE.test(file)).slice(0, MAX_BREAK_FILES);
}

/** The file with one line that throws at its top, after a "#!" line if there is one. */
export function broken(text: string): string {
	if (!text.startsWith("#!")) return `${BREAK_LINE}${NL}${text}`;
	const end = text.indexOf(NL);
	return end < 0 ? `${text}${NL}${BREAK_LINE}${NL}` : `${text.slice(0, end + 1)}${BREAK_LINE}${NL}${text.slice(end + 1)}`;
}

function sameText(a: string, b: string): boolean {
	return existsSync(a) && existsSync(b) && readFileSync(a, "utf8") === readFileSync(b, "utf8");
}

/** True when the copy may use the checkout's installed packages: the same lock file, or without one the same package.json. */
export function samePackages(target: string, tree: string): boolean {
	const lock = "package-lock.json";
	const name = existsSync(join(target, lock)) || existsSync(join(tree, lock)) ? lock : "package.json";
	return sameText(join(target, name), join(tree, name));
}

const OTHER_PACKAGES = "other packages";

/** True when every line the change added is still in its file in this folder. */
export function stillThere(diff: string, dir: string): boolean {
	return hunksOf(diff).filter((hunk) => hunk.added.length > 0).every((hunk) => {
		const path = join(dir, hunk.file);
		if (!existsSync(path)) return false;
		const text = readFileSync(path, "utf8");
		return hunk.added.every((line) => line.trim() === "" || text.includes(line));
	});
}

/** Check 4 for one merge. jobId: package updates are not for this test. */
export async function breakTest(jobId: string, mergeSha: string, diff: string, deps: BreakDeps): Promise<CheckResult> {
	const files = codeFilesOf(diff);
	if (jobId.startsWith("pkg-") || files.length === 0) return { state: "NOT_APPLICABLE", detail: "the merge changed no code file" };
	const run = deps.run ?? runCommand;
	const limit = deps.limitMs ?? TEST_LIMIT_MS;
	const clock = deps.clock ?? Date.now;
	const npm = findNpm() ?? "npm";
	const runTests = deps.runTests ?? ((cwd: string) => runRepoCommand(npm, ["test"], { cwd, timeout: limit }));
	/** The tests' result, or undefined when the run went over the limit. */
	const tests = async (): Promise<boolean | undefined> => {
		const start = clock();
		const result = await runTests(deps.tree);
		return clock() - start >= limit ? undefined : result.exitCode === 0;
	};
	/** The test in a copy at one commit; OTHER_PACKAGES when that commit cannot use the checkout's packages. */
	const at = async (commit: string, note: string): Promise<CheckResult | typeof OTHER_PACKAGES> => {
		const added = await run(deps.git, ["worktree", "add", "--force", "--detach", deps.tree, commit], { cwd: deps.target, timeout: 120_000 });
		if (added.exitCode !== 0) return notRun("no copy of the repository could be made at the merge commit");
		try {
			if (existsSync(join(deps.target, "node_modules"))) {
				if (!samePackages(deps.target, deps.tree)) return OTHER_PACKAGES;
				symlinkSync(join(deps.target, "node_modules"), join(deps.tree, "node_modules"), "dir");
			}
			if (note && !stillThere(diff, deps.tree)) return notRun("the merge commit needs other packages than the checkout has, and the change is no longer in the checkout's code");
			const whole = await tests();
			if (whole === undefined) return notRun("the tests ran over the time limit");
			if (!whole) return notRun(`the tests already fail${note ? " at the checkout's commit" : " at the merge commit"}, before anything is broken`);
			const unreached: string[] = [];
			for (const file of files) {
				const path = join(deps.tree, file);
				if (!existsSync(path)) continue;
				const text = readFileSync(path, "utf8");
				let pass: boolean | undefined;
				try {
					writeFileSync(path, broken(text));
					pass = await tests();
				} finally {
					writeFileSync(path, text);
				}
				if (pass === undefined) return notRun(`the tests ran over the time limit with ${file} broken`);
				if (pass) unreached.push(file);
			}
			if (unreached.length > 0) return { state: "FAIL", detail: `the tests still pass with ${unreached.join(", ")} broken: no test reaches ${unreached.length === 1 ? "it" : "them"}${note}` };
			return { state: "PASS", detail: `the tests fail when ${files.join(", ")} ${files.length === 1 ? "is" : "are"} broken, so they load ${files.length === 1 ? "it" : "them"}${note}` };
		} finally {
			await run(deps.git, ["worktree", "remove", "--force", deps.tree], { cwd: deps.target, timeout: 120_000 });
		}
	};
	const first = await at(mergeSha, "");
	if (first !== OTHER_PACKAGES) return first;
	// The checkout has other packages now. The same change, where it is still in the code, is tested at the checkout's own commit.
	const second = await at("HEAD", " (tested at the checkout's commit, which still has the change)");
	return second === OTHER_PACKAGES ? notRun("the merge commit needs other packages than the checkout has") : second;
}
