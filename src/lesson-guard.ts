/**
 * Lessons as guards.
 *
 * An accepted lesson (lessons/<id>.json) is one more rule in the two places that already stop a bad change:
 * the Checker's step guard, which stops a fix before a pull request is opened, and the Reviewer's rules, which
 * keep a pull request for a person. A lesson can only stop a change. It can never allow one.
 *
 *   - the lessons are read once, at the start of the night
 *   - a lesson file that cannot be used stops the night before the first job: a night must not run with one guard missing
 *   - the lesson drill runs before every night: every lesson must still stop the change it was learned from, and
 *     still allow its controls. The result is kept in the night's folder (lesson-drill.json)
 *   - if the lessons cannot be read in the middle of a night, the change is stopped, not allowed
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { lessonDrill } from "./lesson-proposal.js";
import { lessonReason, loadLessons, type Lesson } from "./lessons.js";
import { appendLog } from "./log.js";

const NL = String.fromCharCode(10);
export const LESSON_DRILL_FILE = "lesson-drill.json";

let loaded: Lesson[] | undefined;

/** Where the accepted lessons are: the lessons folder of NightTrace itself, not of the repository it works on. */
export function lessonsDir(): string {
	return process.env.NIGHTTRACE_LESSONS_DIR || fileURLToPath(new URL("../lessons", import.meta.url));
}

/** The accepted lessons, read once. A file that cannot be used throws with its name. */
export function nightLessons(): Lesson[] {
	loaded ??= loadLessons(lessonsDir());
	return loaded;
}

/** Read the lessons again at the next use. */
export function forgetLessons(): void {
	loaded = undefined;
}

/** Why an accepted lesson stops this change, such as "lesson L001: it swallows ...", or undefined when none does. */
export function learnedReason(diff: string): string | undefined {
	try {
		return lessonReason(diff, nightLessons());
	} catch (error) {
		return `the lessons cannot be read, so no change passes: ${error instanceof Error ? error.message : String(error)}`;
	}
}

/**
 * Read the lessons and run the lesson drill before a night; the result is kept in the night's folder.
 * Gives the reason the night must not start, or undefined when it may.
 */
export async function lessonDrillBeforeNight(nightDir: string): Promise<string | undefined> {
	forgetLessons();
	let lessons: Lesson[];
	try {
		lessons = nightLessons();
	} catch (error) {
		return `${error instanceof Error ? error.message : String(error)}. Fix the file or take it out of lessons/.`;
	}
	const drill = lessonDrill(lessons);
	mkdirSync(nightDir, { recursive: true });
	writeFileSync(`${nightDir}/${LESSON_DRILL_FILE}`, JSON.stringify({ ...drill, lessons: lessons.map((lesson) => ({ id: lesson.id, title: lesson.title, traps: lesson.traps.length, controls: lesson.controls.length })) }, null, 2) + NL);
	await appendLog("NightTrace", drill.summary);
	return drill.ok ? undefined : `${drill.summary}. A lesson no longer stops the mistake it was learned from.`;
}
