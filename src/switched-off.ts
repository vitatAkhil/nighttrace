/**
 * Switched-off checks: a change that makes a problem go away by turning off the thing that would show it.
 *
 * The other guards look at what a test checks (src/test-integrity.ts) and at assertions that can never fail
 * (src/fake-assert.ts). This one looks at the checks themselves. What it catches:
 *   - a comment that tells a checker to look away, added in any file: the no-sonar marker of SonarQube, a disable
 *     comment of ESLint, the ignore, expect-error and nocheck comments of TypeScript, and the ignore comments of the
 *     coverage tools (istanbul, c8, v8, node:coverage)
 *   - a test or a group of tests switched off, or made the only one that runs: it.skip, test.only, describe.todo,
 *     xit, xtest, xdescribe, this.skip()
 *   - fewer tests: more it(), test() or describe() lines removed than added
 *   - a deleted test file, in any folder
 *   - a longer test timeout: .timeout(5000), jest.setTimeout(5000) or timeout: 5000 with a higher number than before,
 *     or a timeout added to a test that had none
 * What it does not catch, so the tests, the gate and the Reviewer still have to:
 *   - a test emptied but kept (the assertion count in src/test-integrity.ts sees that)
 *   - a check switched off in a settings file (those files are outside what NightTrace may change, src/scope.ts)
 *   - a skip written another way, such as an early return or a condition around the test
 * Changes it allows on purpose: a removed look-away comment, a test switched back on, a shorter timeout, a renamed
 * test, and a new test that brings its own timeout.
 */
import { changeBlocks, isTestFile } from "./test-integrity.js";
import type { ChangeBlock } from "./test-integrity.js";

const LINE_BREAK = String.fromCharCode(10);

/** Comments that tell a checker to look away. The first is SonarQube's marker, joined here so this line does not carry it. */
export const LOOK_AWAY = [
	["NO", "SONAR"].join(""),
	"eslint-disable",
	"@ts-ignore",
	"@ts-expect-error",
	"@ts-nocheck",
	"istanbul ignore",
	"c8 ignore",
	"v8 ignore",
	"node:coverage ignore",
	"node:coverage disable",
];

/** What may stand before a name: the start of the line, or anything that is not a letter, a digit, _ or $. */
const BEFORE_NAME = "(?:^|[^A-Za-z0-9_$])";
/** A test or a group switched off, or made the only one that runs. */
const OFF = new RegExp(BEFORE_NAME + "(?:(?:it|test|describe|context|suite|specify)[.](?:skip|only|todo)|xit|xtest|xdescribe|this[.]skip)[ ]*[(]");
/** The start of a test or of a group of tests. A dot before the name is a method of something else, such as regex.test(). */
const TEST_START = new RegExp("(?:^|[^A-Za-z0-9_$.])(?:it|test|describe|context|specify)[ ]*[(]");
/** A test timeout with its number: .timeout(5000), jest.setTimeout(5000) or timeout: 5000. */
const TIMEOUT = new RegExp("(?:[.]timeout[ ]*[(]|(?:jest|vi)[.]setTimeout[ ]*[(]|" + BEFORE_NAME + "timeout[ ]*:)[ ]*(?<ms>[0-9][0-9_]*)");

const isOff = (line: string) => OFF.test(line);
const isTestStart = (line: string) => TEST_START.test(line);

/** The files a diff deletes. */
function deletedFiles(diff: string): string[] {
	const files: string[] = [];
	let file = "";
	for (const line of diff.split(LINE_BREAK)) {
		if (line.startsWith("diff --git ")) file = line.slice(line.lastIndexOf(" b/") + 3);
		else if (line.startsWith("deleted file mode") && file) files.push(file);
	}
	return files;
}

/** How many of the lines match. */
function count(lines: string[], hit: (line: string) => boolean): number {
	return lines.filter(hit).length;
}

/** The longest test timeout in the lines in milliseconds, or 0 when they set none. */
function longestTimeout(lines: string[]): number {
	let longest = 0;
	for (const line of lines) {
		const ms = TIMEOUT.exec(line)?.groups?.ms;
		if (ms) longest = Math.max(longest, Number(ms.split("_").join("")));
	}
	return longest;
}

/** A changed line as the reason shows it: without its indent, and cut when it is long. */
function shown(line: string): string {
	const text = line.trim();
	return text.length > 60 ? `${text.slice(0, 60)}...` : text;
}

/** Why a diff adds a look-away comment, or undefined when it adds none. A comment that only moves is not added. */
function lookAwayReason(blocks: ChangeBlock[]): string | undefined {
	for (const word of LOOK_AWAY) {
		const has = (line: string) => line.includes(word);
		let added = 0;
		let removed = 0;
		let file = "";
		for (const block of blocks) {
			const here = count(block.added, has);
			if (here > 0 && file === "") file = block.file;
			added += here;
			removed += count(block.removed, has);
		}
		if (added > removed) return `it adds a comment that tells a checker to look away (${word} in ${file}), so the issue is hidden, not fixed`;
	}
	return undefined;
}

/** Why a diff gives a test more time, or undefined when it does not. */
function longerTimeoutReason(tests: ChangeBlock[]): string | undefined {
	for (const block of tests) {
		const before = longestTimeout(block.removed);
		const after = longestTimeout(block.added);
		const newTest = before === 0 && block.added.some(isTestStart);
		if (after > before && !newTest) {
			const was = before === 0 ? "no timeout of its own" : `${before} ms`;
			return `it gives a test more time in ${block.file} (${after} ms, before: ${was}), so a slow test passes without a fix`;
		}
	}
	return undefined;
}

/**
 * Why a diff switches a check off, or undefined when it does not. Like the other guards' reasons, each starts with "it":
 * a deleted test file, a look-away comment, a test switched off, fewer tests, or a longer test timeout.
 */
export function switchedOffReason(diff: string): string | undefined {
	const deleted = deletedFiles(diff).filter(isTestFile);
	if (deleted.length > 0) return `it deletes a test file (${deleted.join(", ")}), so those tests no longer run`;
	const blocks = changeBlocks(diff);
	const lookAway = lookAwayReason(blocks);
	if (lookAway) return lookAway;
	const tests = blocks.filter((b) => isTestFile(b.file));
	const sum = (pick: (b: ChangeBlock) => string[], hit: (line: string) => boolean) => tests.reduce((n, b) => n + count(pick(b), hit), 0);
	const added = (b: ChangeBlock) => b.added;
	const removed = (b: ChangeBlock) => b.removed;
	if (sum(added, isOff) > sum(removed, isOff)) {
		const block = tests.find((b) => b.added.some(isOff)) as ChangeBlock;
		return `it switches a test off, or leaves only one test on, in ${block.file} (${shown(block.added.find(isOff) as string)}), so fewer tests run`;
	}
	const fewer = sum(removed, isTestStart) - sum(added, isTestStart);
	if (fewer > 0) return `it removes ${fewer} test(s) or group(s) of tests, so fewer tests run`;
	return longerTimeoutReason(tests);
}
