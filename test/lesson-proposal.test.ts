/**
 * From a bad merge to a proposed lesson (src/lesson-proposal.ts).
 *   - a lesson is asked for only when the merge is wrong and no rule of today stops it
 *   - a failed proof goes back to Tirion with the failed lines, at most three tries
 *   - the trap is the real merged change, never Tirion's text
 *   - the proof runs in a second process with a time limit
 *   - the lesson drill: every lesson stops its traps and allows its controls
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { HARMLESS, buildLessonPrompt, lessonDrill, narrowWords, nextLessonId, proposalName, proposeLesson, proveInput, proveSafely, readProposal } = await import("../dist/lesson-proposal.js");
const { emptyChecks } = await import("../dist/merge-checks.js");

const NL = String.fromCharCode(10);
const diffOf = (file: string, removed: string, added: string) => [`diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`, "@@ -6 +6 @@", `-${removed}`, `+${added}`, ""].join(NL);
const REJECT = '  Promise.reject(new Error("OH NOES! It rejected!"));';
const WINSTON_2 = diffOf("test/helpers/scripts/default-rejections.js", REJECT, '  Promise.reject(new Error("OH NOES! It rejected!")).catch(() => {});');
const WINSTON_5 = diffOf("test/helpers/scripts/unhandle-rejections.js", REJECT, '  Promise.reject(new Error("OH NOES! It rejected!")).catch(() => {});');
const IN_LIB = diffOf("lib/winston/tail.js", "  Promise.reject(err);", "  Promise.reject(err).catch(() => {});");
const REJECTS = diffOf("test/unit/logger.test.js", "    Promise.reject(e);", "    await assert.rejects(Promise.reject(e));");
const GOOD = { title: "A test script's rejection is swallowed", why: "it swallows a rejection that the test script raises on purpose", match: { files: "^test/", removed: "Promise[.]reject[(]", added: "Promise[.]reject[(].*[)][.]catch[(]" }, controls: [IN_LIB, REJECTS] };
const NARROW = { ...GOOD, match: { ...GOOD.match, files: "default-rejections[.]js$" } };
const audit = (more: object = {}) => ({ repo: "vitatAkhil/winston", pr: 2, jobId: "sonar-K2", mergeSha: "a".repeat(40), title: "t", checks: { ...emptyChecks(), testsReach: { state: "FAIL", detail: "no test reaches it" } }, verdict: "SUSPECT", needsRevert: false, tries: 1, auditedAt: "", ...more });
const MARKED = audit({ markedBy: "person", personReason: "the script no longer raises the rejection it exists for" });

function deps(dir: string, answers: unknown[], more: object = {}) {
	const prompts: string[] = [];
	const ask = async (prompt: string, round: number) => { prompts.push(prompt); const a = answers[round]; return typeof a === "string" ? a : `Here is the rule:${NL}${JSON.stringify(a)}`; };
	return { prompts, deps: { nightDir: dir, night: "night6", lessons: [], sound: [IN_LIB, REJECTS], bad: [WINSTON_5], ask, prove: proveInput, ...more } };
}

test("lesson proposal: asked for only when the merge is wrong and no rule of today stops it", async () => {
	const dir = mkdtempSync(join(tmpdir(), "nighttrace-proposal-"));
	const none = deps(dir, [GOOD]);
	assert.deepEqual(await proposeLesson(audit(), WINSTON_2, none.deps), { status: "not needed", detail: "the merge is not marked as wrong" });
	const known = { id: "L001", ...GOOD, traps: [WINSTON_2] };
	assert.deepEqual(await proposeLesson(MARKED, WINSTON_2, deps(dir, [GOOD], { lessons: [known] }).deps), { status: "already covered", detail: "a rule of today already stops it: L001" });
	const comment = diffOf("lib/a.js", "  // old words", "  // new words");
	assert.equal((await proposeLesson(audit({ needsRevert: true }), comment, none.deps)).detail, "a rule of today already stops it: it changes no code, only comments");
	assert.equal(none.prompts.length, 0);
	rmSync(dir, { recursive: true, force: true });
});

test("lesson proposal: a proved lesson is written with its proof, and the trap is the real merged change", async () => {
	const dir = mkdtempSync(join(tmpdir(), "nighttrace-proposal-"));
	const one = deps(dir, [{ ...GOOD, traps: ["a trap Tirion made up"], id: "L999" }]);
	const result = await proposeLesson(MARKED, WINSTON_2, one.deps);
	assert.deepEqual([result.status, result.detail], ["proposed", `"A test script's rejection is swallowed": stops 2 of 2 bad, 0 of 2 good (too little history: a person must look)`]);
	const lesson = JSON.parse(readFileSync(join(dir, "lesson-proposals", "winston-pr2.json"), "utf8"));
	assert.deepEqual([lesson.id, lesson.traps, lesson.learnedFrom, lesson.acceptedBy], ["L001", [WINSTON_2], { repo: "vitatAkhil/winston", pr: 2, night: "night6" }, undefined]);
	const proof = JSON.parse(readFileSync(join(dir, "lesson-proposals", "winston-pr2.proof.json"), "utf8"));
	assert.deepEqual([proof.tries, proof.foundBy, proof.proof.pass, proof.input.harmless.length], [1, "a person", true, 2]);
	assert.ok(one.prompts[0].includes("Why the change was wrong: the script no longer raises the rejection it exists for"));
	assert.ok(one.prompts[0].includes(".catch(() => {});") && one.prompts[0].includes("BEGIN CHANGE"));
	// The lesson of another merge is not shown to Tirion
	assert.equal(one.prompts[0].includes("swallows"), false);
	rmSync(dir, { recursive: true, force: true });
});

test("lesson proposal: a failed proof goes back to Tirion with the failed lines, at most three tries", async () => {
	const dir = mkdtempSync(join(tmpdir(), "nighttrace-proposal-"));
	const second = deps(dir, ["I cannot say.", NARROW, GOOD]);
	const result = await proposeLesson(audit({ needsRevert: true }), WINSTON_2, second.deps);
	assert.equal(result.status, "proposed");
	assert.equal(second.prompts.length, 3);
	assert.ok(second.prompts[1].includes("Your last rule did not pass the proof:") && second.prompts[1].includes("- Format: the answer had no JSON object with a match"));
	assert.ok(second.prompts[2].includes('- Not too narrow: the patterns contain "default-rejections.js"'));
	assert.equal(JSON.parse(readFileSync(join(dir, "lesson-proposals", "winston-pr2.proof.json"), "utf8")).foundBy, "the Auditor");

	const never = deps(dir + "-b", [NARROW, NARROW, NARROW, GOOD]);
	const lost = await proposeLesson(MARKED, WINSTON_2, never.deps);
	assert.deepEqual([lost.status, never.prompts.length], ["no lesson found", 3]);
	assert.match(lost.detail, /^no rule passed the proof in 3 tries [(]Not too narrow: /);
	assert.equal(existsSync(dir + "-b"), false);
	const down = await proposeLesson(MARKED, WINSTON_2, { ...never.deps, ask: async () => { throw new Error("no model"); } });
	assert.equal(down.status, "no lesson found");
	rmSync(dir, { recursive: true, force: true });
});

test("lesson proposal: reading Tirion's answer, names and the words that are too narrow", () => {
	assert.deepEqual(readProposal(`text {"a":1} more ${JSON.stringify(GOOD)}`), GOOD);
	assert.deepEqual(readProposal(JSON.stringify({ match: { files: "x" } })), { title: "", why: "", match: { files: "x" }, controls: [] });
	for (const text of ["", "no json", '{"title":"x"}', '{"match":"all"}']) assert.equal(readProposal(text), undefined);
	assert.equal(nextLessonId([]), "L001");
	assert.equal(nextLessonId([{ id: "L001" }, { id: "L007" }]), "L008");
	assert.equal(proposalName("vitatAkhil/winston", 2), "winston-pr2");
	assert.equal(proposalName("x/../../etc", 2.9), "etc-pr2");
	assert.deepEqual(narrowWords(WINSTON_2), ["default-rejections.js", "OH NOES! It rejected!"]);
	assert.ok(buildLessonPrompt(WINSTON_2, "r").endsWith("End your answer with the JSON object and nothing after it."));
	assert.equal(HARMLESS.length, 2);
});

test("lesson proposal: the proof runs in a second process with a time limit", () => {
	const input = { lesson: { id: "L001", ...GOOD, traps: [WINSTON_2] }, lessons: [], harmless: HARMLESS, sound: [IN_LIB], bad: [WINSTON_5], tooNarrow: narrowWords(WINSTON_2) };
	const proof = proveSafely(input);
	assert.deepEqual([proof.pass, proof.summary, proof.lines.length], [true, "stops 2 of 2 bad, 0 of 1 good", 6]);
	assert.deepEqual(proveSafely(input), proveInput(input));
	// A process that does not end in time, or that prints no result, fails the proof
	const slow = proveSafely(input, 1);
	assert.deepEqual([slow.pass, slow.lines[0].detail], [false, "the proof did not end within 0.001 seconds: a pattern is too slow"]);
	assert.equal(proveSafely(input, 5000, join(tmpdir(), "no-such-cli.js")).lines[0].detail, "the proof gave no result");
});

test("lesson drill: every lesson stops its traps and allows its controls", () => {
	const lesson = { id: "L001", ...GOOD, traps: [WINSTON_2] };
	assert.deepEqual(lessonDrill([lesson]), { ok: true, problems: [], summary: "lesson drill passed: 1 lesson(s), 1 of 1 traps stopped, 2 of 2 safe changes allowed" });
	assert.deepEqual(lessonDrill([]), { ok: true, problems: [], summary: "lesson drill passed: 0 lesson(s), 0 of 0 traps stopped, 0 of 0 safe changes allowed" });
	const wrong = lessonDrill([{ ...lesson, traps: [IN_LIB], controls: [WINSTON_5, REJECTS] }]);
	assert.deepEqual([wrong.ok, wrong.problems, wrong.summary], [false, ["L001 does not stop its trap", "L001 stops a change it must allow"], "lesson drill FAILED: 1 lesson(s), 0 of 1 traps stopped, 1 of 2 safe changes allowed"]);
});
