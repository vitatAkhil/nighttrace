/**
 * Lessons: rules NightTrace learned from its own bad merges.
 *
 * A lesson is data, not code: a small JSON file in lessons/ with up to three patterns. It says "a change like this
 * one was merged once and was wrong". The guards read the accepted lessons and stop a change that matches one.
 *
 * The rules a lesson can never break:
 *   - it can only block: it can stop a change, never allow one or switch off another guard
 *   - NightTrace never runs code a model wrote as a guard; a model may only propose the patterns
 *   - a person accepts every lesson; this file only reads, matches and proves
 *   - a broken lesson file is an error with its name, never a silent skip: skipping it would remove a guard
 *
 * How a lesson matches: in ONE hunk of a diff, the file matches "files", at least one removed line matches
 * "removed" (when given) and at least one added line matches "added" (when given).
 *
 * A pattern from a model could be slow on purpose or by accident, so only safe patterns are let in: short, no
 * lookaround, no backreference, no repeat inside a repeated group, and never one that matches an empty line.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const BS = String.fromCharCode(92);
const NL = String.fromCharCode(10);
export const MAX_PATTERN = 200;
export const MAX_LINE = 500;
/** With fewer good merges than this, the proof says its history is too little to trust. */
export const MIN_HISTORY = 5;

export interface LessonMatch {
	files: string;
	removed?: string;
	added?: string;
}

export interface Lesson {
	id: string;
	title: string;
	/** Ends the sentence "lesson L001: ...", so it says what the change does wrong. */
	why: string;
	learnedFrom?: { repo: string; pr: number; night?: string };
	match: LessonMatch;
	/** Diffs this lesson must stop. NightTrace fills them from the real merged diff, never a model. */
	traps: string[];
	/** Similar diffs that must stay allowed. */
	controls: string[];
	acceptedBy?: string;
	acceptedAt?: string;
}

/** Why a pattern is not let in, or undefined when it is safe. */
export function unsafePattern(pattern: unknown): string | undefined {
	if (typeof pattern !== "string" || pattern.length === 0) return "it is empty";
	if (pattern.length > MAX_PATTERN) return `it is longer than ${MAX_PATTERN} characters`;
	for (const look of ["(?=", "(?!", "(?<=", "(?<!"]) if (pattern.includes(look)) return "it has a lookahead or a lookbehind";
	/** For each open group: does it hold a repeat? */
	const groups: boolean[] = [];
	let inClass = false;
	for (let i = 0; i < pattern.length; i++) {
		const c = pattern[i];
		if (c === BS) {
			const next = pattern[i + 1] ?? "";
			if ((next >= "1" && next <= "9") || next === "k") return "it has a backreference";
			i++;
			continue;
		}
		if (inClass) {
			if (c === "]") inClass = false;
			continue;
		}
		if (c === "[") inClass = true;
		else if (c === "(") groups.push(false);
		else if (c === ")") {
			const held = groups.pop() ?? false;
			const repeated = ["*", "+", "{"].includes(pattern[i + 1] ?? "");
			if (held && repeated) return "it repeats a group that already has a repeat inside";
			if ((held || repeated) && groups.length > 0) groups[groups.length - 1] = true;
		} else if ((c === "*" || c === "+" || c === "{") && groups.length > 0) groups[groups.length - 1] = true;
	}
	let made: RegExp;
	try {
		made = new RegExp(pattern);
	} catch {
		return "it does not compile";
	}
	return made.test("") ? "it matches an empty line" : undefined;
}

/** What is wrong with a lesson, or undefined when it can be used. */
export function lessonProblem(value: unknown): string | undefined {
	const lesson = value as Partial<Lesson> | null;
	if (typeof lesson !== "object" || lesson === null || Array.isArray(lesson)) return "it is not a JSON object";
	if (typeof lesson.id !== "string" || !/^L[0-9]{3,}$/.test(lesson.id)) return "its id is not like L001";
	for (const field of ["title", "why"] as const) if (typeof lesson[field] !== "string" || lesson[field].trim() === "") return `it has no ${field}`;
	const match = lesson.match;
	if (typeof match !== "object" || match === null) return "it has no match";
	if (match.removed === undefined && match.added === undefined) return "its match has neither removed nor added";
	for (const field of ["files", "removed", "added"] as const) {
		if (field !== "files" && match[field] === undefined) continue;
		const problem = unsafePattern(match[field]);
		if (problem) return `its ${field} pattern is refused: ${problem}`;
	}
	for (const field of ["traps", "controls"] as const) {
		const list = lesson[field];
		if (!Array.isArray(list) || list.some((item) => typeof item !== "string")) return `its ${field} are not a list of diffs`;
	}
	return lesson.traps?.length === 0 ? "it has no trap" : undefined;
}

export interface Hunk {
	file: string;
	removed: string[];
	added: string[];
}

/** The hunks of a diff: per hunk its file, the lines it takes away and the lines it adds. Longer lines are left out. */
export function hunksOf(diff: string): Hunk[] {
	const hunks: Hunk[] = [];
	let file = "";
	let inHunk = false;
	for (const line of diff.split(NL)) {
		if (line.startsWith("diff --git ")) inHunk = false;
		else if (!inHunk && line.startsWith("--- a/")) file = line.slice(6);
		else if (!inHunk && line.startsWith("+++ b/")) file = line.slice(6);
		else if (line.startsWith("@@")) {
			inHunk = true;
			hunks.push({ file, removed: [], added: [] });
		} else if (inHunk && line.length <= MAX_LINE + 1) {
			if (line.startsWith("-")) hunks.at(-1)?.removed.push(line.slice(1));
			else if (line.startsWith("+")) hunks.at(-1)?.added.push(line.slice(1));
		}
	}
	return hunks;
}

/** True when one hunk of the diff is the kind of change the lesson is about. */
export function lessonMatches(lesson: Lesson, diff: string): boolean {
	const files = new RegExp(lesson.match.files);
	const removed = lesson.match.removed === undefined ? undefined : new RegExp(lesson.match.removed);
	const added = lesson.match.added === undefined ? undefined : new RegExp(lesson.match.added);
	return hunksOf(diff).some((hunk) => files.test(hunk.file)
		&& (!removed || hunk.removed.some((line) => removed.test(line)))
		&& (!added || hunk.added.some((line) => added.test(line))));
}

/** Why the lessons stop this change, such as "lesson L001: it swallows ...", or undefined when none matches. */
export function lessonReason(diff: string, lessons: Lesson[]): string | undefined {
	const hit = lessons.find((lesson) => lessonMatches(lesson, diff));
	return hit ? `lesson ${hit.id}: ${hit.why}` : undefined;
}

/**
 * The accepted lessons in a folder, by id. No folder means no lessons.
 * A file that cannot be used throws with its name: the night must not start with one guard missing.
 */
export function loadLessons(dir = "lessons"): Lesson[] {
	if (!existsSync(dir)) return [];
	const lessons: Lesson[] = [];
	for (const name of readdirSync(dir).filter((file) => file.endsWith(".json")).sort((a, b) => a.localeCompare(b))) {
		let value: unknown;
		try {
			value = JSON.parse(readFileSync(join(dir, name), "utf8"));
		} catch {
			throw new Error(`lesson file ${name} cannot be used: it is not valid JSON`);
		}
		const problem = lessonProblem(value);
		if (problem) throw new Error(`lesson file ${name} cannot be used: ${problem}`);
		const lesson = value as Lesson;
		if (lessons.some((other) => other.id === lesson.id)) throw new Error(`lesson file ${name} cannot be used: the id ${lesson.id} is used twice`);
		lessons.push(lesson);
	}
	return lessons;
}

export interface ProofLine {
	id: "P1" | "P2" | "P3" | "P4" | "P5" | "P6";
	name: string;
	pass: boolean;
	detail: string;
}

export interface ProofContext {
	/** Today's guards on a diff: the reason they stop it, or undefined. */
	guards: (diff: string) => string | undefined;
	/** The lessons accepted so far. */
	lessons: Lesson[];
	/** Diffs that must stay allowed whatever the lesson: the safe changes of the guard drill. */
	harmless: string[];
	/** The diffs of merges the audit found sound. */
	sound: string[];
	/** The diffs of the other merges known to be bad; the traps of the lesson are counted too. */
	bad?: string[];
	/** Words that would make the lesson fit one pull request only: its file name, its error text. */
	tooNarrow?: string[];
}

export interface Proof {
	pass: boolean;
	/** True when there were too few good merges to trust P5: a person must see that. */
	thinHistory: boolean;
	/** "stops X of Y bad, 0 of Z good", from real counts. */
	summary: string;
	lines: ProofLine[];
}

/** The proof of a proposed lesson, by code. Every line must pass before a person is asked to accept it. */
export function proveLesson(value: unknown, context: ProofContext): Proof {
	const lines: ProofLine[] = [];
	const add = (id: ProofLine["id"], name: string, pass: boolean, detail: string) => lines.push({ id, name, pass, detail });
	const problem = lessonProblem(value);
	add("P1", "Format", !problem, problem ?? "valid, and every pattern is safe");
	if (problem) return { pass: false, thinHistory: false, summary: "not proved: the format is wrong", lines };
	const lesson = value as Lesson;
	const stops = (diff: string) => lessonMatches(lesson, diff);

	const covered = lesson.traps.map((trap) => context.guards(trap) ?? lessonReason(trap, context.lessons)).filter((reason) => reason !== undefined);
	add("P2", "New", covered.length === 0, covered.length === 0 ? "no guard and no lesson of today stops the trap" : `already covered: ${covered[0]}`);

	const missed = lesson.traps.filter((trap) => !stops(trap)).length;
	add("P3", "Works", missed === 0, missed === 0 ? `stops ${lesson.traps.length} of ${lesson.traps.length} trap(s)` : `misses ${missed} of ${lesson.traps.length} trap(s)`);

	const safe = [...lesson.controls, ...context.harmless];
	const blocked = safe.filter(stops).length;
	const enough = lesson.controls.length >= 2;
	add("P4", "Harmless", blocked === 0 && enough, !enough ? "it needs two controls of its own" : blocked === 0 ? `allows all ${safe.length} safe change(s)` : `stops ${blocked} of ${safe.length} safe change(s)`);

	const goodStopped = context.sound.filter(stops).length;
	const thinHistory = context.sound.length < MIN_HISTORY;
	add("P5", "History", goodStopped === 0, goodStopped > 0 ? `stops ${goodStopped} of ${context.sound.length} good merge(s)` : thinHistory ? `too little history: only ${context.sound.length} good merge(s) to check against` : `allows all ${context.sound.length} good merge(s)`);

	// Compared by letters and digits only, so "a[.]js" in a pattern is still the file name "a.js"
	const plain = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");
	const patterns = plain([lesson.match.files, lesson.match.removed ?? "", lesson.match.added ?? ""].join(NL));
	const narrow = (context.tooNarrow ?? []).filter((word) => plain(word).length > 3 && patterns.includes(plain(word)));
	add("P6", "Not too narrow", narrow.length === 0, narrow.length === 0 ? "the patterns name no file and no error text of the pull request" : `the patterns contain "${narrow[0]}"`);

	const bad = [...lesson.traps, ...(context.bad ?? [])];
	const summary = `stops ${bad.filter(stops).length} of ${bad.length} bad, ${goodStopped} of ${context.sound.length} good`;
	return { pass: lines.every((line) => line.pass), thinHistory, summary, lines };
}
