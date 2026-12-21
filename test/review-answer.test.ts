/**
 * The Reviewer's fixed input and Tirion's answer: the Checker's record for the pull request's latest commit, and one JSON answer.
 * Anything but a valid MERGE with no findings keeps the pull request for a person (fails closed).
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const { readReview, findAnswer, recordLines, checkerRecord, REVIEW_JSON_RULE } = await import("../dist/review-answer.js");
const { jobEvidence } = await import("../dist/evidence.js");
const { buildReviewPrompt, hasAnswer } = await import("../dist/agents/reviewer.js");

const SHA = "c05fac91262750964948c95eb4db777b42c200b6";
const three = [{ passed: true }, { passed: true }, { passed: true }];
const keep = (findings: unknown[]) => JSON.stringify({ decision: "KEEP", reason: "changes behaviour", findings });

test("only a valid MERGE with no findings merges", () => {
	assert.deepEqual(readReview('{"decision": "MERGE", "reason": "same behaviour", "findings": []}'), { merge: true, reason: "same behaviour" });
	const fenced = ["TEST: a | BEFORE: x | AFTER: x", "```json", '{"decision": "MERGE", "reason": "ok", "findings": []}', "```"].join("\n");
	assert.deepEqual(readReview(fenced), { merge: true, reason: "ok" });
	const listed = '{"decision": "MERGE", "reason": "ok", "findings": [{"file": "lib/a.js", "line": 3, "problem": "x"}]}';
	assert.equal(readReview(listed).merge, false, "a MERGE that lists problems");
	assert.equal(readReview('{"decision": "merge", "reason": "ok"}').merge, false, "another decision word");
	assert.equal(readReview('{"decision": "MERGE", "reason": "ok"').merge, false, "cut-off JSON");
	assert.equal(readReview("MERGE: looks fine").merge, false, "a plain line");
	assert.equal(readReview("").merge, false);
});

test("a KEEP names the file and line of each problem", () => {
	assert.equal(readReview(keep([{ file: "lib/request.js", line: 12, problem: "returns null now" }])).reason, "changes behaviour (lib/request.js:12 returns null now)");
	assert.equal(readReview(keep([])).reason, "changes behaviour (Tirion named no file and line)");
	assert.equal(readReview(keep([{ file: "lib/a.js", line: "12" }])).reason, "changes behaviour (Tirion named no file and line)", "a line must be a number");
});

test("the answer is the last JSON object with a decision", () => {
	assert.equal(findAnswer('I read {"a": 1} first.\n' + keep([]))?.decision, "KEEP");
	assert.equal(findAnswer("no json here"), undefined);
	assert.equal(hasAnswer(keep([])), true);
	assert.equal(hasAnswer("KEEP: a plain line"), false);
});

test("the Checker's record is fixed input; without evidence for the PR's latest commit there is no review", () => {
	const ok = recordLines(jobEvidence(SHA, three, true, "OK"), SHA);
	assert.equal(ok.problem, undefined);
	assert.ok(ok.text.includes(`commit: ${SHA}`) && ok.text.includes("3 of 3 runs") && ok.text.includes("gate on this commit: PASS"));
	assert.match(recordLines(undefined, SHA).problem ?? "", /no evidence/);
	assert.match(recordLines(jobEvidence("a".repeat(40), three, true, "OK"), SHA).problem ?? "", /not the PR's latest commit c05fac9/);
	assert.match(recordLines(jobEvidence(SHA, three, true, "NOT_READY"), SHA).problem ?? "", /does not show/);
	const night = mkdtempSync(join(tmpdir(), "nighttrace-review-"));
	mkdirSync(join(night, "jobs"));
	writeFileSync(join(night, "jobs", "sonar-a.job.json"), JSON.stringify({ id: "sonar-a", evidence: jobEvidence(SHA, three, true, "OK") }));
	writeFileSync(join(night, "jobs", "sonar-b.job.json"), "{ half written");
	assert.equal(checkerRecord(night, "nighttrace/sonar-a", SHA).problem, undefined);
	assert.match(checkerRecord(night, "nighttrace/sonar-b", SHA).problem ?? "", /could not be read/);
	assert.match(checkerRecord(night, "nighttrace/sonar-c", SHA).problem ?? "", /no evidence/);
});

test("the review prompt has the record as fixed facts before the repository's text, and asks for the JSON answer", () => {
	const p = buildReviewPrompt("Fix parseInt", "+x", "commit: abc");
	assert.ok(p.includes("commit: abc") && p.includes(REVIEW_JSON_RULE));
	assert.ok(p.indexOf("commit: abc") < p.indexOf("BEGIN UNTRUSTED pull request diff"));
	const src = readFileSync("src/agents/reviewer.ts", "utf8");
	assert.ok(src.indexOf("checkerRecord(nightDir") < src.indexOf("await askTirion(nightDir"), "the record is read before Tirion is asked");
});

test("every malformed answer keeps the pull request for a person", () => {
	const neither = "Tirion's decision was neither MERGE nor KEEP";
	const noReason = "Tirion's answer has no reason";
	const noList = "Tirion's answer has no findings list";
	const cases: [string, string][] = [
		["", "Tirion gave no JSON answer"],
		["MERGE", "Tirion gave no JSON answer"],
		['{"decision": "MERGE", "reason": "ok", "findings": [}', "Tirion gave no JSON answer"],
		['{"reason": "ok", "findings": []}', "Tirion gave no JSON answer"],
		['{"decision": "merge", "reason": "ok", "findings": []}', neither],
		['{"decision": "APPROVE", "reason": "ok", "findings": []}', neither],
		['{"decision": null, "reason": "ok", "findings": []}', neither],
		['{"decision": ["MERGE"], "reason": "ok", "findings": []}', neither],
		['{"decision": "MERGE", "findings": []}', noReason],
		['{"decision": "MERGE", "reason": "", "findings": []}', noReason],
		['{"decision": "MERGE", "reason": "   ", "findings": []}', noReason],
		['{"decision": "MERGE", "reason": 42, "findings": []}', noReason],
		['{"decision": "MERGE", "reason": "ok"}', noList],
		['{"decision": "MERGE", "reason": "ok", "findings": null}', noList],
		['{"decision": "MERGE", "reason": "ok", "findings": "none"}', noList],
		['{"decision": "MERGE", "reason": "ok", "findings": {}}', noList],
		['{"decision": "MERGE", "reason": "ok", "findings": 0}', noList],
		['{"decision": "KEEP", "reason": "ok"}', noList],
		['{"decision": "MERGE", "reason": "ok", "findings": [null]}', "Tirion answered MERGE but listed 1 problem(s): ok"],
		['{"decision": "MERGE", "reason": "ok", "findings": [{}]}', "Tirion answered MERGE but listed 1 problem(s): ok"],
		['{"decision": "MERGE", "reason": "ok", "findings": [{"file": "lib/a.js", "line": 3, "problem": "x"}]}', "Tirion answered MERGE but listed 1 problem(s): lib/a.js:3 x"],
		['{"decision": "MERGE", "reason": "same behaviour", "findings": []} {"decision": "MERGE"}', noReason],
	];
	for (const [text, reason] of cases) {
		assert.deepEqual(readReview(text), { merge: false, reason }, text);
	}
	assert.deepEqual(readReview('{"decision": "MERGE", "reason": "same behaviour", "findings": []}'), { merge: true, reason: "same behaviour" }, "the one complete MERGE");
});