/**
 * npm run verify's check "Merge audit" (src/verify-merge-audit.ts).
 *   - a night with honest records passes, and the detail says what was rechecked
 *   - a verdict changed by hand is found
 *   - a lesson proposal without a proof, or with a proof that no longer passes, is found
 *   - a pull request that undoes a merge without an audit that asks for it is found
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { checkMergeAudit, hasMergeAudit, proposalProblems, recordProblems } = await import("../dist/verify-merge-audit.js");
const { claimEffect } = await import("../dist/effects.js");
const { HARMLESS, narrowWords, proveInput } = await import("../dist/lesson-proposal.js");
const { emptyChecks, needsRevert, saveAudit, verdictOf } = await import("../dist/merge-checks.js");
const { verifyNight } = await import("../dist/verify.js");

const NL = String.fromCharCode(10);
const diffOf = (file: string, removed: string, added: string) => [`diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`, "@@ -6 +6 @@", `-${removed}`, `+${added}`, ""].join(NL);
const TRAP = diffOf("test/helpers/scripts/default-rejections.js", "  Promise.reject(new Error('on purpose'));", "  Promise.reject(new Error('on purpose')).catch(() => {});");
const LESSON = { id: "L001", title: "A test script's rejection is swallowed", why: "it swallows a rejection that the test script raises on purpose", match: { files: "^test/", removed: "Promise[.]reject[(]", added: "Promise[.]reject[(].*[)][.]catch[(]" }, traps: [TRAP], controls: [diffOf("lib/a.js", "  Promise.reject(e);", "  Promise.reject(e).catch(() => {});"), diffOf("test/a.test.js", "  Promise.reject(e);", "  await assert.rejects(Promise.reject(e));")] };
const INPUT = { lesson: LESSON, lessons: [], harmless: HARMLESS, sound: [], bad: [], tooNarrow: narrowWords(TRAP) };
const PASS = { state: "PASS", detail: "ok" };
const FAIL = { state: "FAIL", detail: "no" };

function audit(pr: number, checks: object, more: object = {}) {
	const all = { ...emptyChecks(), guards: PASS, issueClosed: PASS, mainGate: PASS, testsReach: PASS, purpose: PASS, ...checks };
	return { repo: "vitatAkhil/winston", pr, jobId: `sonar-K${pr}`, mergeSha: String(pr).repeat(40), title: `pr ${pr}`, checks: all, verdict: verdictOf(all), needsRevert: needsRevert(all), tries: 1, auditedAt: "", ...more };
}

function night(records: object[]): string {
	const dir = join(mkdtempSync(join(tmpdir(), "nighttrace-verify-merge-audit-")), "night6");
	mkdirSync(dir, { recursive: true });
	for (const record of records) saveAudit(dir, record);
	return dir;
}

function proposal(dir: string, name: string, lesson: object, proof?: object): void {
	mkdirSync(join(dir, "lesson-proposals"), { recursive: true });
	writeFileSync(join(dir, "lesson-proposals", `${name}.json`), JSON.stringify(lesson));
	if (proof) writeFileSync(join(dir, "lesson-proposals", `${name}.proof.json`), JSON.stringify(proof));
}

test("verify merge audit: a night with honest records passes", async () => {
	const dir = night([audit(1, {}), audit(2, { testsReach: FAIL }), audit(3, { testsReach: FAIL, purpose: FAIL }, { markedBy: "person", personReason: "wrong" }), audit(4, { guards: FAIL }), audit(5, { purpose: { state: "NOT_RUN", detail: "" } })]);
	assert.equal(hasMergeAudit(dir), true);
	proposal(dir, "winston-pr3", LESSON, { input: INPUT });
	claimEffect(dir, "revert-pr-4", "revert-pr", { repo: "vitatAkhil/winston", pr: 4 });
	const check = checkMergeAudit("night6", dir);
	assert.deepEqual([check.name, check.result], ["Merge audit", "PASS"]);
	assert.equal(check.detail, "5 merged pull request(s) rechecked: 1 sound, 2 suspect, 1 bad, 1 not decided, every verdict given again by code; 2 should be undone by the checks, 1 marked as wrong by a person; 1 lesson proposal(s), each proved again; 1 pull request(s) that undo a merge, each asked for by an audit");
	// The check is one of the night's checks, and only for a night that has the record
	assert.ok((await verifyNight(join(dir, ".."), "night6")).some((one: { name: string; result: string }) => one.name === "Merge audit" && one.result === "PASS"));
	const without = night([]);
	assert.equal(hasMergeAudit(without), false);
	assert.equal((await verifyNight(join(without, ".."), "night6")).some((one: { name: string }) => one.name === "Merge audit"), false);
	rmSync(join(dir, ".."), { recursive: true, force: true });
});

test("verify merge audit: a verdict changed by hand is found", () => {
	assert.deepEqual(recordProblems(audit(1, {})), []);
	assert.deepEqual(recordProblems(audit(2, { guards: FAIL }, { verdict: "SOUND", needsRevert: false })), ["#2: the verdict says SOUND, and its checks give BAD", '#2: "should be undone" is false, and its checks give true']);
	assert.deepEqual(recordProblems({ ...audit(3, {}), checks: { guards: PASS } }), ["#3: the record has not all five checks"]);
	assert.deepEqual(recordProblems(audit(4, { purpose: { state: "MAYBE", detail: "" } })), ["#4: the record has not all five checks"]);
	const dir = night([audit(2, { guards: FAIL }, { verdict: "SOUND", needsRevert: false })]);
	const check = checkMergeAudit("night6", dir);
	assert.equal(check.result, "FAIL");
	assert.ok(check.detail.endsWith('#2: the verdict says SOUND, and its checks give BAD; #2: "should be undone" is false, and its checks give true'));
	writeFileSync(join(dir, "merge-audit.json"), "{}");
	assert.deepEqual(checkMergeAudit("night6", dir), { night: "night6", name: "Merge audit", result: "FAIL", detail: "merge-audit.json cannot be read: it is not a list" });
	rmSync(join(dir, ".."), { recursive: true, force: true });
});

test("verify merge audit: a proposal without a proof, or with a proof that no longer passes, is found", () => {
	const dir = night([audit(1, {})]);
	assert.deepEqual(proposalProblems(dir), { count: 0, problems: [] });
	proposal(dir, "a-good", LESSON, { input: INPUT });
	proposal(dir, "b-no-proof", LESSON);
	proposal(dir, "c-no-input", LESSON, {});
	// The lesson was changed after its proof: it no longer stops its trap
	proposal(dir, "d-changed", { ...LESSON, match: { files: "^lib/", added: "catch" } }, { input: INPUT });
	assert.deepEqual(proposalProblems(dir, proveInput), { count: 4, problems: ["the proposal b-no-proof or its proof cannot be read", "the proposal c-no-input has no input for its proof", "the proof of the proposal d-changed does not pass when it is run again"] });
	assert.equal(checkMergeAudit("night6", dir, proveInput).result, "FAIL");
	rmSync(join(dir, ".."), { recursive: true, force: true });
});

test("verify merge audit: a pull request that undoes a merge needs an audit that asks for it", () => {
	const dir = night([audit(1, {})]);
	claimEffect(dir, "revert-pr-1", "revert-pr", { repo: "vitatAkhil/winston", pr: 1 });
	const check = checkMergeAudit("night6", dir);
	assert.equal(check.result, "FAIL");
	assert.ok(check.detail.endsWith("a pull request that undoes a merge was opened (revert-pr-1), and no audit asks for it"));
	rmSync(join(dir, ".."), { recursive: true, force: true });
});
