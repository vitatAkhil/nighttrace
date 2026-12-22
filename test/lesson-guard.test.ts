/**
 * Lessons as guards (src/lesson-guard.ts).
 *   - with no lesson, nothing changes
 *   - an accepted lesson keeps a pull request for a person, in the Reviewer's rules
 *   - a lesson can only stop a change: the rules that close a pull request still come first
 *   - a lesson file that cannot be used stops the night, and stops every change in the middle of one
 *   - the lesson drill runs before a night and its result is kept
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "nighttrace-lesson-guard-"));
process.env.NIGHTTRACE_RUNS_DIR = join(dir, "runs");
process.env.NIGHTTRACE_LESSONS_DIR = join(dir, "lessons");

const { LESSON_DRILL_FILE, forgetLessons, learnedReason, lessonDrillBeforeNight, lessonsDir, nightLessons } = await import("../dist/lesson-guard.js");
const { ruleDecision } = await import("../dist/agents/reviewer.js");

const NL = String.fromCharCode(10);
const diffOf = (file: string, removed: string, added: string) => [`diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`, "@@ -6 +6 @@", `-${removed}`, `+${added}`, ""].join(NL);
const WINSTON = diffOf("test/helpers/scripts/default-rejections.js", "  Promise.reject(new Error('on purpose'));", "  Promise.reject(new Error('on purpose')).catch(() => {});");
const IN_LIB = diffOf("lib/winston/tail.js", "  Promise.reject(err);", "  Promise.reject(err).catch(() => {});");
const REJECTS = diffOf("test/unit/logger.test.js", "    Promise.reject(e);", "    await assert.rejects(Promise.reject(e));");
const L001 = { id: "L001", title: "A test script's rejection is swallowed", why: "it swallows a rejection that the test script raises on purpose", match: { files: "^test/", removed: "Promise[.]reject[(]", added: "Promise[.]reject[(].*[)][.]catch[(]" }, traps: [WINSTON], controls: [IN_LIB, REJECTS] };
const PR = { headRefName: "nighttrace/sonar-K2" };
const REASON = "lesson L001: it swallows a rejection that the test script raises on purpose";

function lessons(files: Record<string, unknown>): void {
	rmSync(join(dir, "lessons"), { recursive: true, force: true });
	mkdirSync(join(dir, "lessons"), { recursive: true });
	for (const [name, value] of Object.entries(files)) writeFileSync(join(dir, "lessons", name), typeof value === "string" ? value : JSON.stringify(value));
	forgetLessons();
}

test("lesson guard: with no lesson, nothing changes", () => {
	forgetLessons();
	assert.equal(lessonsDir(), join(dir, "lessons"));
	assert.deepEqual(nightLessons(), []);
	assert.equal(learnedReason(WINSTON), undefined);
	assert.equal(ruleDecision(PR, "SUCCESS", WINSTON), undefined);
});

test("lesson guard: an accepted lesson keeps the pull request for a person", () => {
	lessons({ "L001.json": L001 });
	assert.equal(learnedReason(WINSTON), REASON);
	assert.deepEqual(ruleDecision(PR, "SUCCESS", WINSTON), { action: "keep", reason: REASON });
	// The changes the lesson must allow still pass
	for (const diff of [IN_LIB, REJECTS]) {
		assert.equal(learnedReason(diff), undefined);
		assert.equal(ruleDecision(PR, "SUCCESS", diff), undefined);
	}
	// A lesson can only stop a change: a failed gate still closes the pull request
	assert.deepEqual(ruleDecision(PR, "FAILURE", WINSTON), { action: "close", reason: "the SonarQube quality gate failed" });
	// The lessons are read once: a file added in the middle of a night is not used until the next night
	writeFileSync(join(dir, "lessons", "L002.json"), JSON.stringify({ ...L001, id: "L002", match: { files: "^lib/", added: "catch" } }));
	assert.equal(learnedReason(IN_LIB), undefined);
	forgetLessons();
	assert.equal(nightLessons().length, 2);
});

test("lesson guard: the lesson drill runs before a night and its result is kept", async () => {
	lessons({ "L001.json": L001 });
	const nightDir = join(dir, "runs", "night-a");
	assert.equal(await lessonDrillBeforeNight(nightDir), undefined);
	const kept = JSON.parse(readFileSync(join(nightDir, LESSON_DRILL_FILE), "utf8"));
	assert.deepEqual([kept.ok, kept.summary, kept.lessons], [true, "lesson drill passed: 1 lesson(s), 1 of 1 traps stopped, 2 of 2 safe changes allowed", [{ id: "L001", title: "A test script's rejection is swallowed", traps: 1, controls: 2 }]]);
	assert.ok(readFileSync(join(dir, "runs", "night-shift.log"), "utf8").includes("lesson drill passed: 1 lesson(s)"));

	lessons({});
	assert.equal(await lessonDrillBeforeNight(join(dir, "runs", "night-b")), undefined);
	assert.equal(JSON.parse(readFileSync(join(dir, "runs", "night-b", LESSON_DRILL_FILE), "utf8")).summary, "lesson drill passed: 0 lesson(s), 0 of 0 traps stopped, 0 of 0 safe changes allowed");
});

test("lesson guard: a lesson that no longer stops its trap, or a file that cannot be used, stops the night", async () => {
	// The file is valid when it is read, but its trap is a change the lesson does not stop
	lessons({ "L001.json": { ...L001, traps: [IN_LIB] } });
	assert.equal(await lessonDrillBeforeNight(join(dir, "runs", "night-c")), "lesson drill FAILED: 1 lesson(s), 0 of 1 traps stopped, 2 of 2 safe changes allowed. A lesson no longer stops the mistake it was learned from.");
	assert.equal(JSON.parse(readFileSync(join(dir, "runs", "night-c", LESSON_DRILL_FILE), "utf8")).ok, false);

	lessons({ "L001.json": L001, "L002.json": "{" });
	assert.equal(await lessonDrillBeforeNight(join(dir, "runs", "night-d")), "lesson file L002.json cannot be used: it is not valid JSON. Fix the file or take it out of lessons/.");
	// In the middle of a night a broken file stops every change; it never lets one through
	assert.equal(learnedReason(IN_LIB), "the lessons cannot be read, so no change passes: lesson file L002.json cannot be used: it is not valid JSON");
	assert.deepEqual(ruleDecision(PR, "SUCCESS", IN_LIB), { action: "keep", reason: "the lessons cannot be read, so no change passes: lesson file L002.json cannot be used: it is not valid JSON" });
	lessons({});
	rmSync(dir, { recursive: true, force: true });
});
