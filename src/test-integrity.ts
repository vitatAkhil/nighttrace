/**
 * Weakened tests: a change that makes a SonarQube issue go away by changing what a test checks.
 *
 * Night 1 on express passed the tests, the SonarQube gate and the Reviewer while it did this:
 *   - Promise.reject() became Promise.reject(new Error('Rejected promise')) in tests named
 *     "should pass rejected promise without value", so they no longer test a rejection without a value
 *   - getExpectedClientAddress(test._server) became '127.0.0.1' in the req.ip tests, so they expect a fixed address
 *
 * These checks are code, not a prompt rule: the Checker refuses such a change and the Reviewer leaves it for a person.
 * Only test files count, and fixture, mock and snapshot files. What it catches:
 *   - a changed line: a computed expected value made fixed, an expected value or a test input changed (strings, numbers,
 *     true, false, null), a weaker assertion (strictEqual to equal, a value check to ok), or part of an assertion removed.
 *     A removed and an added line are compared when a block of the diff removes and adds the same number of lines, and
 *     a block's removed lines and added lines are also compared as one line each, so a change over several lines counts too
 *   - a changed or removed line in a fixtures, __fixtures__, mocks, __mocks__ or __snapshots__ folder, or a .snap file
 *   - fewer assertion lines, or fewer setup and teardown hooks (before, after, beforeEach, afterEach, beforeAll, afterAll)
 *   - a line moved past an assertion, or an assertion moved past other code, inside one part (hunk) of the diff
 * What it does not catch, so the tests, the gate and the Reviewer still have to:
 *   - a change inside a setup or teardown hook that keeps the hook and changes no literal, such as another function call
 *   - an assertion that now checks another variable or property, such as assert.equal(a.x, 1) to assert.equal(a.y, 1)
 *   - a move between parts of the diff that git shows far apart
 *   - a weaker check written another way, such as a matcher it does not know or a helper function
 *   - changes in a test helper outside the test folders
 * Changes it allows on purpose: quote style, a useless escape, number separators, require('x') to require('node:x'),
 * a removed assertion message, a stronger assertion, and assertions that swap places with each other.
 */

/** A test file: inside a test, tests, __tests__ or spec folder, or named *.test.* or *.spec.*. */
export function isTestFile(path: string): boolean {
	return /(^|\/)(?:test|tests|__tests__|spec)\//.test(path) || /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(path);
}

/** Folders that hold the data and stand-ins that tests use. */
const FIXTURE_FOLDERS = ["fixtures", "__fixtures__", "mocks", "__mocks__", "__snapshots__"];

/** A fixture, mock or snapshot file: the data and stand-ins that tests use. */
export function isFixtureFile(path: string): boolean {
	return path.endsWith(".snap") || path.split("/").slice(0, -1).some((folder) => FIXTURE_FOLDERS.includes(folder));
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

/** A setup or teardown hook. */
const HOOK = /\b(?:before|after)(?:Each|All)?\s*\(/;
/** A backslash before a character that has no escape of its own, such as the one in '\-'. */
const USELESS_ESCAPE = /\\([^bfnrtvux0-7])/g;
/** Checks that only look at whether a value is there or truthy. */
const VAGUE = ["ok", "exist", "toBeTruthy", "toBeDefined"];
/** For each assertion, the weaker ones a fix must not turn it into. */
const WEAKER: Record<string, string[]> = {
	strictEqual: ["equal", ...VAGUE],
	deepStrictEqual: ["deepEqual", "equal", ...VAGUE],
	notStrictEqual: ["notEqual", ...VAGUE],
	notDeepStrictEqual: ["notDeepEqual", ...VAGUE],
	equal: VAGUE,
	deepEqual: VAGUE,
	match: VAGUE,
	toStrictEqual: ["toEqual", ...VAGUE],
	toEqual: VAGUE,
	toBe: VAGUE,
	eql: VAGUE,
};

/** A literal: a string or number (LITERAL), or true, false, null or undefined. */
function isLiteral(text: string): boolean {
	return LITERAL.test(text) || /^(?:true|false|null|undefined)$/.test(text);
}

/** True for a line of only spaces, brackets and punctuation, such as }); */
function onlyPunctuation(text: string): boolean {
	return [...text].every((c) => c.trim() === "" || "{}()[];,".includes(c));
}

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

/** One line of a part (hunk) of a diff: " " unchanged, "-" removed or "+" added, and its text without the indent. */
interface HunkLine {
	kind: string;
	text: string;
}

/** Each part (hunk) of a unified diff with its file, unchanged lines included. */
function hunks(diff: string): { file: string; lines: HunkLine[] }[] {
	const out: { file: string; lines: HunkLine[] }[] = [];
	let file = "";
	let lines: HunkLine[] | undefined;
	for (const line of diff.split("\n")) {
		if (line.startsWith("diff --git ")) {
			lines = undefined;
		} else if (!lines && line.startsWith("+++ ")) {
			file = line.slice(4).replace(/^b\//, "");
		} else if (line.startsWith("@@")) {
			lines = [];
			out.push({ file, lines });
		} else if (lines && /^[ +-]/.test(line)) {
			lines.push({ kind: line[0], text: line.slice(1).trim() });
		}
	}
	return out;
}

/** The files that a diff creates (shown as --- /dev/null). */
function createdFiles(diff: string): Set<string> {
	const out = new Set<string>();
	const lines = diff.split("\n");
	for (let i = 1; i < lines.length; i++) {
		if (lines[i - 1] === "--- /dev/null" && lines[i].startsWith("+++ ")) out.add(lines[i].slice(4).replace(/^b\//, ""));
	}
	return out;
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

/** The value of a literal: a string without its quotes and useless escapes, a number, or the word. */
function literalValue(text: string): string {
	if (/^['"`]/.test(text)) return text.slice(1, -1).replaceAll(USELESS_ESCAPE, "$1");
	return /^-?\d/.test(text) ? String(Number(text)) : text;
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

/** The assertion methods a line uses: the names of its calls, ok for a bare assert(...), and chai's exist and ok. */
function checkNames(line: string): Set<string> {
	const names = new Set([...line.matchAll(/\.(\w+)\s*\(/g)].map((m) => m[1]));
	if (/\bassert\s*\(/.test(line)) names.add("ok");
	if (/\.(?:to|should)\./.test(line)) {
		for (const m of line.matchAll(/\.(exist|ok)\b(?!\s*\()/g)) names.add(m[1]);
	}
	return names;
}

/** The assertion a line had and the weaker one it now has, such as "strictEqual became equal", or "". */
function weakerCheck(before: string, after: string): string {
	const was = checkNames(before);
	const now = checkNames(after);
	for (const strong of Object.keys(WEAKER)) {
		if (!was.has(strong) || now.has(strong)) continue;
		const weak = WEAKER[strong].find((w) => now.has(w) && !was.has(w));
		if (weak) return `${strong} became ${weak}`;
	}
	return "";
}

/** What an assertion loses when its changed part only gets shorter, or "" when it loses nothing that checks (punctuation or a message). */
function lostPart(removed: string, added: string): string {
	if (removed.length <= added.length || !removed.includes(added)) return "";
	const lost = removed.replace(added, "").trim();
	return /^[;,]*$/.test(lost) || /^,\s*(['"`]).*\1$/.test(lost) ? "" : lost;
}

/** Why a changed assertion line checks less or something else, or undefined. */
function weakenedCheck(file: string, before: string, after: string, removed: string, added: string): string | undefined {
	if (CALL.test(removed) && isLiteral(added)) {
		return `it replaces a computed expected value in ${file} with a fixed one (${shown(removed)} became ${shown(added)}), so the test no longer checks the real value`;
	}
	if (isLiteral(removed) && isLiteral(added) && literalValue(removed) !== literalValue(added)) {
		return `it changes an expected value in ${file} (${shown(removed)} became ${shown(added)}), so the test now expects something else`;
	}
	const weaker = weakerCheck(before, after);
	if (weaker) return `it makes an assertion in ${file} weaker (${weaker}), so the test checks less`;
	const lost = lostPart(removed, added);
	if (lost) return `it removes part of an assertion in ${file} (${shown(lost)}), so the test checks less`;
	return undefined;
}

/** Why a changed line that is not an assertion hands the code under test different input, or undefined. */
function changedInput(file: string, prefix: string, removed: string, added: string, suffix: string): string | undefined {
	const call = callName(prefix);
	if (removed === "" && added !== "" && INPUT_CALLS.has(call) && suffix.startsWith(")")) {
		return `it changes a test's input in ${file}: ${call}() now gets a value (${shown(added)}), so the test no longer checks a call without one`;
	}
	if (isLiteral(removed) && isLiteral(added)) {
		const was = literalValue(removed);
		const now = literalValue(added);
		if (was !== now && now !== `node:${was}`) {
			return `it changes a test's input in ${file} (${shown(removed)} became ${shown(added)}), so the test runs with other data`;
		}
	}
	return undefined;
}

/** Why one changed test line weakens the test, or undefined. */
function weakenedLine(file: string, before: string, after: string): string | undefined {
	const { prefix, removed, added, suffix } = differingPart(before.trim(), after.trim());
	if (ASSERTION.test(before)) return weakenedCheck(file, before, after, removed, added);
	return changedInput(file, prefix, removed, added, suffix);
}

/**
 * Why a diff weakens a test, or undefined when it does not. Like fakeFixReason's, each reason starts with "it":
 * a changed fixture, mock or snapshot, a weakened or changed line, fewer assertion lines, fewer setup and teardown hooks,
 * or a line moved past an assertion.
 */
export function weakenedTestReason(diff: string): string | undefined {
	const created = createdFiles(diff);
	const blocks = changeBlocks(diff);
	const fixture = blocks.find((b) => isFixtureFile(b.file) && !created.has(b.file));
	if (fixture) return `it changes a test fixture, mock or snapshot (${fixture.file}), so the tests get other data`;
	let removedChecks = 0;
	let addedChecks = 0;
	let removedHooks = 0;
	let addedHooks = 0;
	const files = new Set<string>();
	for (const block of blocks.filter((b) => isTestFile(b.file))) {
		const reason = weakenedBlock(block);
		if (reason) return reason;
		const removed = block.removed.filter((l) => ASSERTION.test(l)).length;
		const added = block.added.filter((l) => ASSERTION.test(l)).length;
		removedChecks += removed;
		addedChecks += added;
		if (removed > added) files.add(block.file);
		removedHooks += block.removed.filter((l) => HOOK.test(l)).length;
		addedHooks += block.added.filter((l) => HOOK.test(l)).length;
	}
	if (removedChecks > addedChecks) {
		return `it removes ${removedChecks - addedChecks} assertion line(s) from tests (${[...files].join(", ")}), so the tests check less`;
	}
	if (removedHooks > addedHooks) {
		return `it removes ${removedHooks - addedHooks} setup or teardown hook(s) from tests, so the tests run with less setup or clean-up`;
	}
	for (const h of hunks(diff).filter((x) => isTestFile(x.file))) {
		const moved = movedLine(h.file, h.lines);
		if (moved) return moved;
	}
	return undefined;
}

/** The reason for a moved line. */
function movedText(file: string, text: string, isCheck: boolean): string {
	const what = isCheck ? "an assertion" : "a line";
	const past = isCheck ? "other code" : "an assertion";
	return `it moves ${what} in ${file} past ${past} (${shown(text)}), so the test checks at another point`;
}

/** Why a part of a diff moves a line past an assertion, or an assertion past other code, or undefined. */
function movedLine(file: string, lines: HunkLine[]): string | undefined {
	for (let i = 0; i < lines.length; i++) {
		const from = lines[i];
		if (from.kind !== "-" || onlyPunctuation(from.text)) continue;
		const to = lines.findIndex((l) => l.kind === "+" && l.text === from.text);
		if (to === -1) continue;
		const passed = lines.slice(Math.min(i, to) + 1, Math.max(i, to)).filter((l) => l.kind === " " && !onlyPunctuation(l.text));
		const isCheck = ASSERTION.test(from.text);
		if (passed.some((l) => ASSERTION.test(l.text) !== isCheck)) return movedText(file, from.text, isCheck);
	}
	return undefined;
}

/** Why one block of changed test lines weakens a test: the whole block as one line, then line by line. */
function weakenedBlock(block: ChangeBlock): string | undefined {
	if (block.removed.length > 0 && block.added.length > 0 && block.removed.length + block.added.length > 2) {
		const reason = weakenedLine(block.file, block.removed.map((l) => l.trim()).join(""), block.added.map((l) => l.trim()).join(""));
		if (reason) return reason;
	}
	if (block.removed.length !== block.added.length) return undefined;
	for (let i = 0; i < block.removed.length; i++) {
		const reason = weakenedLine(block.file, block.removed[i], block.added[i]);
		if (reason) return reason;
	}
	return undefined;
}
