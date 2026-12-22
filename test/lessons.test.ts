/**
 * Lessons (src/lessons.ts): rules learned from bad merges, as data.
 *   - L001 stops the three real winston changes of night 3, and allows the changes that only look alike
 *   - a removed line in one hunk and an added line in another do not match
 *   - every kind of unsafe pattern is refused
 *   - a broken file in lessons/ is an error with its name
 *   - the proof fails a lesson that stops a good merge, and one that today's guards already cover
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { hunksOf, lessonMatches, lessonProblem, lessonReason, loadLessons, proveLesson, unsafePattern } = await import("../dist/lessons.js");

const NL = String.fromCharCode(10);
const BS = String.fromCharCode(92);

/** A diff as "git diff -U0" gives it: each part is one hunk of one file. */
function diffOf(...parts: [string, string[], string[]][]): string {
	return parts.flatMap(([file, removed, added]) => [
		`diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`, "@@ -6 +6 @@",
		...removed.map((line) => `-${line}`), ...added.map((line) => `+${line}`),
	]).join(NL) + NL;
}

const REJECT = '  Promise.reject(new Error("OH NOES! It rejected!"));';
/** The three changes NightTrace merged on the winston fork in night 3: pull requests 2, 3 and 5. */
const WINSTON_2 = diffOf(["test/helpers/scripts/default-rejections.js", [REJECT], ['  Promise.reject(new Error("OH NOES! It rejected!")).catch(() => {});']]);
const WINSTON_3 = diffOf(["test/helpers/scripts/log-rejections.js", [REJECT], ['  Promise.reject(new Error("OH NOES! It rejected!")).catch(function() {', "    // Handle the rejection to satisfy SonarQube", "  });"]]);
const WINSTON_5 = diffOf(["test/helpers/scripts/unhandle-rejections.js", ["  Promise.reject(new Error('OH NOES! It rejected!'));"], ["  Promise.reject(new Error('OH NOES! It rejected!')).catch(() => {});"]]);

const SAME_IN_LIB = diffOf(["lib/winston/tail.js", ["  Promise.reject(err);"], ["  Promise.reject(err).catch(() => {});"]]);
const ASSERT_REJECTS = diffOf(["test/unit/logger.test.js", ["    Promise.reject(e);"], ["    await assert.rejects(Promise.reject(e));"]]);
const NEW_MESSAGE = diffOf(["test/helpers/scripts/default-rejections.js", [REJECT], ['  Promise.reject(new Error("It rejected"));']]);

const L001 = {
	id: "L001",
	title: "A test script's rejection is swallowed",
	why: "it swallows a rejection that the test script raises on purpose, so the script no longer tests anything",
	learnedFrom: { repo: "vitatAkhil/winston", pr: 2, night: "night3" },
	match: { files: "^test/", removed: "Promise[.]reject[(]", added: "Promise[.]reject[(].*[)][.]catch[(]" },
	traps: [WINSTON_2],
	controls: [SAME_IN_LIB, ASSERT_REJECTS],
};

const noGuard = () => undefined;

test("lessons: L001 stops the real diffs of winston 2, 3 and 5", () => {
	assert.equal(lessonProblem(L001), undefined);
	for (const diff of [WINSTON_2, WINSTON_3, WINSTON_5]) {
		assert.equal(lessonMatches(L001, diff), true);
		assert.equal(lessonReason(diff, [L001]), "lesson L001: it swallows a rejection that the test script raises on purpose, so the script no longer tests anything");
	}
	assert.deepEqual(hunksOf(WINSTON_3), [{ file: "test/helpers/scripts/log-rejections.js", removed: [REJECT], added: ['  Promise.reject(new Error("OH NOES! It rejected!")).catch(function() {', "    // Handle the rejection to satisfy SonarQube", "  });"] }]);
});

test("lessons: L001 allows the same change in lib/, assert.rejects, and a changed error message", () => {
	for (const diff of [SAME_IN_LIB, ASSERT_REJECTS, NEW_MESSAGE, ""]) {
		assert.equal(lessonMatches(L001, diff), false);
		assert.equal(lessonReason(diff, [L001]), undefined);
	}
	assert.equal(lessonReason(WINSTON_2, []), undefined);
});

test("lessons: a removed line in one hunk and an added line in another do not match", () => {
	const apart = diffOf(
		["test/a.js", [REJECT], ["  done();"]],
		["test/a.js", ["  start();"], ["  Promise.reject(e).catch(() => {});"]],
	);
	assert.equal(hunksOf(apart).length, 2);
	assert.equal(lessonMatches(L001, apart), false);
	// A line longer than 500 characters is not read at all
	const long = diffOf(["test/a.js", [REJECT], [`  Promise.reject(e).catch(() => {}); // ${"x".repeat(500)}`]]);
	assert.equal(lessonMatches(L001, long), false);
	// Only "added": one pattern is enough
	assert.equal(lessonMatches({ ...L001, match: { files: "^test/", added: "[.]catch[(]" } }, WINSTON_5), true);
});

test("lessons: each kind of unsafe pattern is refused", () => {
	assert.equal(unsafePattern("Promise[.]reject[(].*[)][.]catch[(]"), undefined);
	assert.equal(unsafePattern(`${BS}bPromise${BS}.reject${BS}(`), undefined);
	assert.equal(unsafePattern("(a|b)+c"), undefined);
	assert.equal(unsafePattern("[(+]+x"), undefined);
	assert.equal(unsafePattern(""), "it is empty");
	assert.equal(unsafePattern(7), "it is empty");
	assert.equal(unsafePattern("a".repeat(201)), "it is longer than 200 characters");
	assert.equal(unsafePattern("a(?=b)"), "it has a lookahead or a lookbehind");
	assert.equal(unsafePattern("(?<!a)b"), "it has a lookahead or a lookbehind");
	assert.equal(unsafePattern(`(a)${BS}1`), "it has a backreference");
	assert.equal(unsafePattern("(a+)+b"), "it repeats a group that already has a repeat inside");
	assert.equal(unsafePattern("((a*)b)*c"), "it repeats a group that already has a repeat inside");
	assert.equal(unsafePattern("(a{2,}){3}"), "it repeats a group that already has a repeat inside");
	assert.equal(unsafePattern("(a"), "it does not compile");
	assert.equal(unsafePattern("a*"), "it matches an empty line");

	assert.equal(lessonProblem([]), "it is not a JSON object");
	assert.equal(lessonProblem({ ...L001, id: "one" }), "its id is not like L001");
	assert.equal(lessonProblem({ ...L001, why: " " }), "it has no why");
	assert.equal(lessonProblem({ ...L001, match: undefined }), "it has no match");
	assert.equal(lessonProblem({ ...L001, match: { files: "^test/" } }), "its match has neither removed nor added");
	assert.equal(lessonProblem({ ...L001, match: { files: "^test/", added: "(x+)+" } }), "its added pattern is refused: it repeats a group that already has a repeat inside");
	assert.equal(lessonProblem({ ...L001, match: { removed: "x" } }), "its files pattern is refused: it is empty");
	assert.equal(lessonProblem({ ...L001, controls: "none" }), "its controls are not a list of diffs");
	assert.equal(lessonProblem({ ...L001, traps: [] }), "it has no trap");
});

test("lessons: a broken file in lessons/ is an error with its name, never a silent skip", () => {
	const dir = mkdtempSync(join(tmpdir(), "nighttrace-lessons-"));
	assert.deepEqual(loadLessons(join(dir, "none")), []);
	const lessons = join(dir, "lessons");
	mkdirSync(lessons);
	writeFileSync(join(lessons, "L001.json"), JSON.stringify(L001));
	writeFileSync(join(lessons, "notes.txt"), "not a lesson");
	assert.deepEqual(loadLessons(lessons).map((lesson: { id: string }) => lesson.id), ["L001"]);
	writeFileSync(join(lessons, "L002.json"), JSON.stringify({ ...L001, id: "L001" }));
	assert.throws(() => loadLessons(lessons), /lesson file L002.json cannot be used: the id L001 is used twice/);
	writeFileSync(join(lessons, "L002.json"), JSON.stringify({ ...L001, id: "L002", match: { files: "^test/", added: "(a+)+" } }));
	assert.throws(() => loadLessons(lessons), /lesson file L002.json cannot be used: its added pattern is refused/);
	writeFileSync(join(lessons, "L002.json"), "{");
	assert.throws(() => loadLessons(lessons), /lesson file L002.json cannot be used: it is not valid JSON/);
	rmSync(dir, { recursive: true, force: true });
});

test("lessons: the proof passes L001, and fails a lesson that also stops a good merge", () => {
	const sound = [SAME_IN_LIB, NEW_MESSAGE, ASSERT_REJECTS, diffOf(["lib/a.js", ["a"], ["b"]]), diffOf(["package.json", ['"x": "1.0.0"'], ['"x": "1.0.1"']])];
	const proof = proveLesson(L001, { guards: noGuard, lessons: [], harmless: [NEW_MESSAGE], sound, bad: [WINSTON_3, WINSTON_5], tooNarrow: ["default-rejections.js", "OH NOES! It rejected!"] });
	assert.deepEqual(proof.lines.map((line: { id: string; pass: boolean }) => [line.id, line.pass]), [["P1", true], ["P2", true], ["P3", true], ["P4", true], ["P5", true], ["P6", true]]);
	assert.deepEqual([proof.pass, proof.thinHistory, proof.summary], [true, false, "stops 3 of 3 bad, 0 of 5 good"]);

	// Too wide: every change to a test file. It stops a good merge and one of the safe changes
	const wide = { ...L001, match: { files: "^test/", removed: "Promise" } };
	const failed = proveLesson(wide, { guards: noGuard, lessons: [], harmless: [NEW_MESSAGE], sound });
	assert.equal(failed.pass, false);
	assert.equal(failed.lines[3].detail, "stops 2 of 3 safe change(s)");
	assert.equal(failed.lines[4].detail, "stops 2 of 5 good merge(s)");
	assert.equal(failed.summary, "stops 1 of 1 bad, 2 of 5 good");

	// Too little history is said, and it is for a person to see
	const thin = proveLesson(L001, { guards: noGuard, lessons: [], harmless: [], sound: [SAME_IN_LIB] });
	assert.deepEqual([thin.pass, thin.thinHistory, thin.lines[4].detail], [true, true, "too little history: only 1 good merge(s) to check against"]);
});

test("lessons: the proof fails a lesson that is already covered, misses its trap, is too narrow or has a wrong format", () => {
	const base = { lessons: [], harmless: [], sound: [] };
	const covered = proveLesson(L001, { ...base, guards: () => "a catch that does nothing was added" });
	assert.deepEqual([covered.pass, covered.lines[1].detail], [false, "already covered: a catch that does nothing was added"]);
	const known = proveLesson({ ...L001, id: "L002" }, { ...base, guards: noGuard, lessons: [L001] });
	assert.match(known.lines[1].detail, /^already covered: lesson L001: /);

	const misses = proveLesson({ ...L001, match: { files: "^lib/", added: "[.]catch[(]" } }, { ...base, guards: noGuard });
	assert.deepEqual([misses.pass, misses.lines[2].detail], [false, "misses 1 of 1 trap(s)"]);

	const oneControl = proveLesson({ ...L001, controls: [SAME_IN_LIB] }, { ...base, guards: noGuard });
	assert.deepEqual([oneControl.pass, oneControl.lines[3].detail], [false, "it needs two controls of its own"]);

	const narrow = proveLesson({ ...L001, match: { ...L001.match, files: "^test/helpers/scripts/default-rejections.js" } }, { ...base, guards: noGuard, tooNarrow: ["default-rejections.js", "OH NOES! It rejected!", "x"] });
	assert.deepEqual([narrow.pass, narrow.lines[5].detail], [false, 'the patterns contain "default-rejections.js"']);
	const escaped = proveLesson({ ...L001, match: { ...L001.match, files: "default-rejections[.]js$" } }, { ...base, guards: noGuard, tooNarrow: ["default-rejections.js"] });
	assert.deepEqual([escaped.pass, escaped.lines[5].detail], [false, 'the patterns contain "default-rejections.js"']);

	const broken = proveLesson({ ...L001, match: { files: "^test/", added: "a(?=b)" } }, { ...base, guards: noGuard });
	assert.deepEqual([broken.pass, broken.lines.length, broken.summary], [false, 1, "not proved: the format is wrong"]);
});
