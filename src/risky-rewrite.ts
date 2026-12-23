/**
 * Rewrites that look the same and are not. In night 7 NightTrace merged them on green tests and a green gate, and a check
 * of every merge found that they changed what the program does:
 *   - a "simpler" regular expression that no longer matched an address inside a sentence (CyberChef PR #111, #115)
 *   - `x | 0` turned into `Math.trunc(x)`: the first gives 0 for Infinity and NaN, the second does not (PR #105)
 *   - a fix that also dropped the line break at the end of the file, which fails the project's own lint (PR #102, #111)
 * Such a change can be right, so it is not refused: it waits for a person.
 */
const BACKSLASH = String.fromCharCode(92);
const LINE_BREAK = String.fromCharCode(10);
/** A slash after one of these (or at the start) opens a regular expression; after a name or a number it divides. */
const BEFORE_REGEX = "(,=:[!&|?{};";

/** The index of the slash that closes a regular expression opened at `open`, or -1. */
function closingSlash(line: string, open: number): number {
	let inClass = false;
	for (let i = open + 1; i < line.length; i++) {
		const c = line[i];
		if (c === BACKSLASH) i++;
		else if (c === "[") inClass = true;
		else if (c === "]") inClass = false;
		else if (c === "/" && !inClass) return i;
	}
	return -1;
}

/** True when the slash at `at` opens a regular expression: it is no comment and no division. */
function opensRegex(line: string, at: number): boolean {
	if (line[at + 1] === "/" || line[at + 1] === "*") return false;
	const before = line.slice(0, at).trimEnd().at(-1);
	return before === undefined || BEFORE_REGEX.includes(before);
}

/** The regular expressions written on one line of code: literals, and what is given to RegExp(...). */
export function regexesOn(line: string): string[] {
	const made = line.indexOf("RegExp(");
	if (made >= 0) return [line.slice(made).trim()];
	const found: string[] = [];
	let open = line.indexOf("/");
	while (open >= 0) {
		const end = opensRegex(line, open) ? closingSlash(line, open) : -1;
		if (end >= 0) found.push(line.slice(open, end + 1));
		open = line.indexOf("/", Math.max(open, end) + 1);
	}
	return found;
}

/** How often a line cuts a number to 32 bits: `x | 0`, `x >> 0`, `x >>> 0` or `~~x`. */
function cuts(line: string): number {
	const parts = line.replaceAll(" ", "").replaceAll("||", "");
	return ["|0", ">>0", "~~"].reduce((sum, mark) => sum + parts.split(mark).length - 1, 0);
}

function hunkReason(removed: string[], added: string[]): string | undefined {
	if (removed.length === 0) return undefined;
	const before = removed.flatMap(regexesOn);
	const after = added.flatMap(regexesOn);
	if (before.length > 0 && before.join(LINE_BREAK) !== after.join(LINE_BREAK)) return "it changes a regular expression, and passing tests do not show that it still matches the same text";
	const count = (lines: string[]) => lines.reduce((sum, line) => sum + cuts(line), 0);
	if (count(removed) > count(added) && added.some((line) => line.includes("Math."))) return "it replaces a 32-bit cut (like | 0) with a Math call, which gives another result for Infinity, NaN and large numbers";
	return undefined;
}

/** Why a diff waits for a person because of a rewrite that may change behaviour, or undefined. */
export function riskyRewriteReason(diff: string): string | undefined {
	let file = "";
	let removed: string[] = [];
	let added: string[] = [];
	let last = "";
	let hadNoBreak = false;
	for (const line of [...diff.split(LINE_BREAK), "@@"]) {
		if (line.startsWith("@@") || line.startsWith("diff --git ")) {
			const reason = file.endsWith(".json") || file.endsWith(".md") ? undefined : hunkReason(removed, added);
			if (reason) return `${file}: ${reason}`;
			removed = [];
			added = [];
			hadNoBreak = false;
		} else if (line.startsWith("+++ ")) file = line.slice("+++ b/".length);
		else if (line.startsWith("--- ")) continue;
		else if (line.startsWith("-")) removed.push(line.slice(1));
		else if (line.startsWith("+")) added.push(line.slice(1));
		else if (line.startsWith(BACKSLASH)) {
			if (last === "-") hadNoBreak = true;
			else if (last === "+" && removed.length > 0 && !hadNoBreak) return `${file}: it also drops the line break at the end of the file`;
		}
		last = line.charAt(0);
	}
	return undefined;
}
