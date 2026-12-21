/**
 * Weakened tests: a change that makes a SonarQube issue go away by changing what a test checks.
 *
 * Night 1 on express passed the tests, the SonarQube gate and the Reviewer while it did this:
 *   - Promise.reject() became Promise.reject(new Error('Rejected promise')) in tests named
 *     "should pass rejected promise without value", so they no longer test a rejection without a value
 *   - getExpectedClientAddress(test._server) became '127.0.0.1' in the req.ip tests, so they expect a fixed address
 *
 * These checks are code, not a prompt rule: the Checker refuses such a change and the Reviewer leaves it for a person.
 * Only test files count. A removed and an added line are compared when a block of the diff removes and adds
 * the same number of lines, and only the part that differs between the two lines is looked at.
 */

/** A test file: inside a test, tests, __tests__ or spec folder, or named *.test.* or *.spec.*. */
export function isTestFile(path: string): boolean {
	return /(^|\/)(?:test|tests|__tests__|spec)\//.test(path) || /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(path);
}

/** Calls whose argument is the value a test hands to the code under test. */
const INPUT_CALLS = new Set(["reject", "resolve", "next", "done", "callback", "cb"]);
/** A string or number literal, such as '127.0.0.1', "a" or 42. */
const LITERAL = /^(?:'[^']*'|"[^"]*"|`[^`$]*`|-?\d+(?:\.\d+)?)$/;
/** A function call, such as getExpectedClientAddress(test._server). */
const CALL = /^[\w$.]+\(.*\)$/;
/** A line that checks a result. */
const ASSERTION = /\b(?:assert|expect)\b|\.should\b/;
/** Characters that belong to one name, number or string, so a changed part is never cut inside one. */
const TOKEN = /[\w$.'"`]/;

export interface ChangeBlock {
	file: string;
	removed: string[];
	added: string[];
}

/** The changed lines of a unified diff: one block per run of removed and added lines, with its file. */
export function changeBlocks(diff: string): ChangeBlock[] {
	const blocks: ChangeBlock[] = [];
	let file = "";
	let inHunk = false;
	let removed: string[] = [];
	let added: string[] = [];
	const flush = () => {
		if (removed.length + added.length > 0) blocks.push({ file, removed, added });
		removed = [];
		added = [];
	};
	for (const line of diff.split("\n")) {
		if (line.startsWith("diff --git ")) {
			flush();
			inHunk = false;
		} else if (!inHunk && line.startsWith("+++ ")) {
			file = line.slice(4).replace(/^b\//, "");
		} else if (line.startsWith("@@")) {
			flush();
			inHunk = true;
		} else if (inHunk && (line.startsWith("-") || line.startsWith("+"))) {
			(line.startsWith("-") ? removed : added).push(line.slice(1));
		} else {
			flush();
		}
	}
	flush();
	return blocks;
}

/** The part of each line between their common start and their common end, widened to whole names, numbers and strings. */
function differingPart(before: string, after: string): { prefix: string; removed: string; added: string; suffix: string } {
	let start = 0;
	while (start < before.length && start < after.length && before[start] === after[start]) start++;
	let end = 0;
	while (end < before.length - start && end < after.length - start && before.at(-1 - end) === after.at(-1 - end)) end++;
	while (start > 0 && TOKEN.test(before[start - 1])) start--;
	while (end > 0 && TOKEN.test(before[before.length - end])) end--;
	return {
		prefix: before.slice(0, start),
		removed: before.slice(start, before.length - end),
		added: after.slice(start, after.length - end),
		suffix: before.slice(before.length - end),
	};
}

/** The value of a literal: a string without its quotes, or a number. */
function literalValue(text: string): string {
	return /^['"`]/.test(text) ? text.slice(1, -1) : String(Number(text));
}

/** The name of the call that a piece of a line ends in, such as reject for "return Promise.reject(", or "". */
function callName(prefix: string): string {
	if (!prefix.endsWith("(")) return "";
	let start = prefix.length - 1;
	while (start > 0 && /[A-Za-z0-9_$]/.test(prefix[start - 1])) start--;
	return prefix.slice(start, -1);
}

/** A short piece of a line for a reason. */
function shown(text: string): string {
	return text.slice(0, 60);
}

/** Why one changed test line weakens the test, or undefined. */
function weakenedLine(file: string, before: string, after: string): string | undefined {
	const { prefix, removed, added, suffix } = differingPart(before.trim(), after.trim());
	const checks = ASSERTION.test(before);
	if (checks && CALL.test(removed) && LITERAL.test(added)) {
		return `it replaces a computed expected value in ${file} with a fixed one (${shown(removed)} became ${shown(added)}), so the test no longer checks the real value`;
	}
	if (checks && LITERAL.test(removed) && LITERAL.test(added) && literalValue(removed) !== literalValue(added)) {
		return `it changes an expected value in ${file} (${shown(removed)} became ${shown(added)}), so the test now expects something else`;
	}
	const call = callName(prefix);
	if (removed === "" && added !== "" && INPUT_CALLS.has(call) && suffix.startsWith(")")) {
		return `it changes a test's input in ${file}: ${call}() now gets a value (${shown(added)}), so the test no longer checks a call without one`;
	}
	return undefined;
}

/**
 * Why a diff weakens a test, or undefined when it does not. Like fakeFixReason's, each reason starts with "it":
 * a computed expected value replaced by a fixed one, an expected value changed, a test input changed
 * (a call that gave the code under test no value now gives one), or fewer assertion lines in tests.
 */
export function weakenedTestReason(diff: string): string | undefined {
	let removedChecks = 0;
	let addedChecks = 0;
	const files = new Set<string>();
	for (const block of changeBlocks(diff).filter((b) => isTestFile(b.file))) {
		if (block.removed.length === block.added.length) {
			for (let i = 0; i < block.removed.length; i++) {
				const reason = weakenedLine(block.file, block.removed[i], block.added[i]);
				if (reason) return reason;
			}
		}
		const removed = block.removed.filter((l) => ASSERTION.test(l)).length;
		const added = block.added.filter((l) => ASSERTION.test(l)).length;
		removedChecks += removed;
		addedChecks += added;
		if (removed > added) files.add(block.file);
	}
	if (removedChecks > addedChecks) {
		return `it removes ${removedChecks - addedChecks} assertion line(s) from tests (${[...files].join(", ")}), so the tests check less`;
	}
	return undefined;
}
