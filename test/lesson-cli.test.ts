/**
 * npm run lessons (src/lesson-cli.ts): what a person does with lessons.
 *   - a person marks a merge as wrong, and it is shown as found by a person, never by the Auditor
 *   - accepting a proposal runs the proof again and writes one file; it does not accept what fails today
 *   - the list shows accepted lessons and open proposals
 *   - the command line: list, drill, prove
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const { acceptProposal, foundBy, listLines, markBad, nightFolder } = await import("../dist/lesson-cli.js");
const { HARMLESS, narrowWords, proveInput } = await import("../dist/lesson-proposal.js");
const { emptyChecks, findAudit, saveAudit } = await import("../dist/merge-checks.js");

const NL = String.fromCharCode(10);
const CLI = resolve("dist/lesson-cli.js");
const diffOf = (file: string, removed: string, added: string) => [`diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`, "@@ -6 +6 @@", `-${removed}`, `+${added}`, ""].join(NL);
const TRAP = diffOf("test/helpers/scripts/default-rejections.js", "  Promise.reject(new Error('on purpose'));", "  Promise.reject(new Error('on purpose')).catch(() => {});");
const LESSON = { id: "L001", title: "A test script's rejection is swallowed", why: "it swallows a rejection that the test script raises on purpose", learnedFrom: { repo: "vitatAkhil/winston", pr: 2, night: "audit" }, match: { files: "^test/", removed: "Promise[.]reject[(]", added: "Promise[.]reject[(].*[)][.]catch[(]" }, traps: [TRAP], controls: [diffOf("lib/a.js", "  Promise.reject(e);", "  Promise.reject(e).catch(() => {});"), diffOf("test/a.test.js", "  Promise.reject(e);", "  await assert.rejects(Promise.reject(e));")] };
const INPUT = { lesson: LESSON, lessons: [], harmless: HARMLESS, sound: [], bad: [], tooNarrow: narrowWords(TRAP) };

function proposal(nightDir: string, name: string, lesson: object = LESSON, proof: object = { input: INPUT }): void {
	mkdirSync(join(nightDir, "lesson-proposals"), { recursive: true });
	writeFileSync(join(nightDir, "lesson-proposals", `${name}.json`), JSON.stringify(lesson));
	writeFileSync(join(nightDir, "lesson-proposals", `${name}.proof.json`), JSON.stringify(proof));
}

test("lessons command: a person marks a merge as wrong, and it is shown as found by a person", () => {
	const dir = mkdtempSync(join(tmpdir(), "nighttrace-lessons-cli-"));
	assert.equal(markBad(dir, "vitatAkhil/winston", 2, "wrong"), "no audit of vitatAkhil/winston #2 here: run npm run audit first");
	const audit = { repo: "vitatAkhil/winston", pr: 2, jobId: "sonar-K2", mergeSha: "a".repeat(40), title: "t", checks: emptyChecks(), verdict: "SUSPECT", needsRevert: false, tries: 1, auditedAt: "" };
	saveAudit(dir, audit);
	assert.equal(foundBy(audit), "found by the Auditor");
	assert.equal(markBad(dir, "vitatAkhil/winston", 2, " "), "a reason is needed");
	assert.equal(markBad(dir, "vitatAkhil/winston", 2, " the script no longer raises its rejection "), "vitatAkhil/winston #2 is marked as wrong, found by a person: the script no longer raises its rejection");
	const marked = findAudit(dir, "vitatAkhil/winston", 2);
	// The verdict of the code stays; only who found it is added
	assert.deepEqual([marked.verdict, marked.needsRevert, marked.markedBy, marked.personReason, foundBy(marked)], ["SUSPECT", false, "person", "the script no longer raises its rejection", "found by a person"]);
	assert.equal(nightFolder(dir, "night6"), join(dir, "night6"));
	for (const bad of ["../x", "a/b", "", ".."]) assert.equal(nightFolder(dir, bad), undefined);
	rmSync(dir, { recursive: true, force: true });
});

test("lessons command: accepting runs the proof again and writes one file", () => {
	const dir = mkdtempSync(join(tmpdir(), "nighttrace-lessons-cli-"));
	const lessons = join(dir, "lessons");
	proposal(dir, "winston-pr2");
	const said = acceptProposal(dir, "winston-pr2", lessons, new Date("2026-12-23T03:30:00Z"), proveInput);
	assert.equal(said, `accepted L001 "A test script's rejection is swallowed": stops 1 of 1 bad, 0 of 0 good. It is in ${lessons}/L001.json; commit it to make it a guard for every night.`);
	const kept = JSON.parse(readFileSync(join(lessons, "L001.json"), "utf8"));
	assert.deepEqual([kept.acceptedBy, kept.acceptedAt, kept.traps.length], ["person", "2026-12-23T03:30:00.000Z", 1]);
	assert.equal(acceptProposal(dir, "winston-pr2", lessons, new Date(), proveInput), "a lesson L001 is accepted already");
	// A second proposal for the same kind of change is covered by L001 now: the proof fails today
	proposal(dir, "winston-pr5", { ...LESSON, id: "L002" });
	assert.match(acceptProposal(dir, "winston-pr5", lessons, new Date(), proveInput), /^not accepted: the proof fails today [(]New: already covered: lesson L001: /);
	assert.equal(existsSync(join(lessons, "L002.json")), false);

	assert.equal(acceptProposal(dir, "nothing", lessons), "no proposal named nothing here");
	assert.equal(acceptProposal(dir, "../winston-pr2", lessons), "no proposal named ../winston-pr2 here");
	proposal(dir, "bad", { ...LESSON, id: "L003", match: { files: "^test/", added: "(a+)+" } });
	assert.match(acceptProposal(dir, "bad", lessons), /^the proposal bad cannot be used: its added pattern is refused/);
	proposal(dir, "noinput", { ...LESSON, id: "L003" }, {});
	assert.equal(acceptProposal(dir, "noinput", lessons), "the proposal noinput cannot be used: its proof has no input");
	writeFileSync(join(dir, "lesson-proposals", "broken.json"), "{");
	assert.equal(acceptProposal(dir, "broken", lessons), "the proposal broken or its proof cannot be read");

	assert.deepEqual(listLines([], join(dir, "none")), ["No lesson is accepted yet."]);
	const runs = join(dir, "runs");
	proposal(join(runs, "night6"), "winston-pr2");
	assert.deepEqual(listLines([kept], runs), ["L001  A test script's rejection is swallowed  (from vitatAkhil/winston #2)", "proposal  night6/winston-pr2  waits for a person: npm run lessons -- accept winston-pr2 --night night6"]);
	rmSync(dir, { recursive: true, force: true });
});

test("lessons command: the command line lists, drills and proves", () => {
	const dir = mkdtempSync(join(tmpdir(), "nighttrace-lessons-cli-"));
	const env = { ...process.env, NIGHTTRACE_RUNS_DIR: join(dir, "runs") };
	const run = (args: string[], input?: string) => spawnSync(process.execPath, [CLI, ...args], { cwd: dir, env, input, encoding: "utf8" });
	assert.equal(run([]).stdout.trim(), "No lesson is accepted yet.");
	assert.equal(run(["drill"]).stdout.trim(), "lesson drill passed: 0 lesson(s), 0 of 0 traps stopped, 0 of 0 safe changes allowed");
	mkdirSync(join(dir, "lessons"));
	writeFileSync(join(dir, "lessons", "L001.json"), JSON.stringify({ ...LESSON, controls: [TRAP] }));
	const failed = run(["drill"]);
	assert.deepEqual([failed.status, failed.stdout.trim().split(NL)[0]], [1, "L001 stops a change it must allow"]);
	assert.equal(JSON.parse(execFileSync(process.execPath, [CLI, "prove"], { cwd: dir, input: JSON.stringify(INPUT), encoding: "utf8" })).pass, true);
	assert.equal(run(["mark", "vitatAkhil/winston", "2", "bad", "wrong"]).stdout.trim(), "no audit of vitatAkhil/winston #2 here: run npm run audit first");
	assert.equal(run(["accept", "winston-pr2"]).stdout.trim(), "no proposal named winston-pr2 here");
	assert.deepEqual([run(["nonsense"]).status, run(["--night", "../x"]).status, run(["propose", "vitatAkhil/winston", "2"]).status], [2, 2, 2]);
	rmSync(dir, { recursive: true, force: true });
});
