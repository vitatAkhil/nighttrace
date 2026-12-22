/**
 * "What I learned last night" in the Morning Brief (src/brief-learned.ts).
 *   - a night without the Auditor's records gets no lines
 *   - the numbers come from the records, and a merge a person marked is shown as found by a person
 *   - a lesson that waits for a person is named with the result of its proof
 *   - records that cannot be read give no line and no error
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { learnedFacts, learnedLines } = await import("../dist/brief-learned.js");
const { emptyChecks, needsRevert, saveAudit, verdictOf } = await import("../dist/merge-checks.js");

const PASS = { state: "PASS", detail: "ok" };
const text = (line: { parts: { text: string }[]; note?: string }) => line.parts.map((part) => part.text).join("") + (line.note ? ` ${line.note}` : "");

function audit(pr: number, checks: object, more: object = {}) {
	const all = { ...emptyChecks(), guards: PASS, issueClosed: PASS, mainGate: PASS, testsReach: PASS, purpose: PASS, ...checks };
	return { repo: "vitatAkhil/winston", pr, jobId: `sonar-K${pr}`, mergeSha: String(pr).repeat(40), title: `pr ${pr}`, checks: all, verdict: verdictOf(all), needsRevert: needsRevert(all), tries: 1, auditedAt: "", ...more };
}

test("brief learned: a night without the Auditor's records gets no lines", () => {
	const dir = mkdtempSync(join(tmpdir(), "nighttrace-brief-learned-"));
	assert.equal(learnedFacts(dir), undefined);
	assert.deepEqual(learnedLines(undefined), []);
	// Records that cannot be read give no line and no error
	writeFileSync(join(dir, "merge-audit.json"), "{");
	writeFileSync(join(dir, "lesson-drill.json"), "{");
	assert.equal(learnedFacts(dir), undefined);
	rmSync(dir, { recursive: true, force: true });
});

test("brief learned: the numbers come from the records, and a person's mark is shown as a person's", () => {
	const dir = mkdtempSync(join(tmpdir(), "nighttrace-brief-learned-"));
	saveAudit(dir, audit(1, {}));
	saveAudit(dir, audit(2, { testsReach: { state: "FAIL", detail: "the tests still pass with the file broken" } }, { markedBy: "person", personReason: "the script no longer raises its rejection" }));
	saveAudit(dir, audit(7, { guards: { state: "FAIL", detail: "it changes no code, only comments" } }));
	saveAudit(dir, audit(9, { purpose: { state: "NOT_RUN", detail: "" } }));
	mkdirSync(join(dir, "lesson-proposals"));
	writeFileSync(join(dir, "lesson-proposals", "winston-pr2.json"), JSON.stringify({ id: "L002", title: "A test script's rejection is swallowed" }));
	writeFileSync(join(dir, "lesson-proposals", "winston-pr2.proof.json"), JSON.stringify({ proof: { summary: "stops 3 of 3 bad, 0 of 9 good" } }));
	writeFileSync(join(dir, "lesson-drill.json"), JSON.stringify({ ok: true, lessons: [{ id: "L001" }] }));

	const facts = learnedFacts(dir);
	assert.deepEqual([facts.audited, facts.sound, facts.suspect, facts.bad, facts.unknown, facts.lessons], [4, 1, 1, 1, 1, 1]);
	assert.deepEqual(facts.undo, [
		{ repo: "vitatAkhil/winston", pr: 2, finding: "the script no longer raises its rejection", by: "a person" },
		{ repo: "vitatAkhil/winston", pr: 7, finding: "it changes no code, only comments", by: "the Auditor" },
	]);
	const lines = learnedLines(facts);
	assert.deepEqual(lines.map(text), [
		"What I learned last night: 4 merges rechecked (1 sound, 1 suspect, 1 bad, 1 not decided)",
		"Merged pull request #2 should be undone: the script no longer raises its rejection (found by a person)",
		"Merged pull request #7 should be undone: it changes no code, only comments (found by the Auditor)",
		"1 lesson waits for you: A test script's rejection is swallowed (stops 3 of 3 bad, 0 of 9 good; a person accepts it with npm run lessons)",
		"1 lesson from earlier nights guarded this night (each still stops the mistake it was learned from)",
	]);
	assert.deepEqual(lines.map((line: { tone: string }) => line.tone), ["warn", "warn", "warn", "warn", "good"]);
	assert.deepEqual(lines[1].link, { text: "PR #2", url: "https://github.com/vitatAkhil/winston/pull/2" });
	rmSync(dir, { recursive: true, force: true });
});

test("brief learned: a clean night is green, more than three undos are counted, and a failed lesson drill is not praised", () => {
	const dir = mkdtempSync(join(tmpdir(), "nighttrace-brief-learned-"));
	saveAudit(dir, audit(1, {}));
	writeFileSync(join(dir, "lesson-drill.json"), JSON.stringify({ ok: false, lessons: [{ id: "L001" }] }));
	const clean = learnedLines(learnedFacts(dir));
	assert.deepEqual([clean.length, clean[0].tone, text(clean[0])], [1, "good", "What I learned last night: 1 merge rechecked (1 sound, 0 suspect, 0 bad, 0 not decided)"]);
	for (const pr of [2, 3, 4, 5, 6]) saveAudit(dir, audit(pr, { guards: { state: "FAIL", detail: "bad" } }));
	mkdirSync(join(dir, "lesson-proposals"));
	writeFileSync(join(dir, "lesson-proposals", "winston-pr2.json"), "{");
	const many = learnedLines(learnedFacts(dir)).map(text);
	assert.equal(many.length, 6);
	assert.equal(many[4], "2 more merged pull request(s) should be undone (see merge-audit.json)");
	assert.equal(many[5], "1 lesson waits for you: winston-pr2 (no proof kept; a person accepts it with npm run lessons)");
	rmSync(dir, { recursive: true, force: true });
});
