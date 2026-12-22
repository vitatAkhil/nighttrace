/**
 * The Auditor's checks (src/merge-checks.ts).
 *   - an issue still open after the merge was analysed is a FAIL; before that analysis, and when SonarQube is down, NOT_RUN
 *   - today's guards and lessons are run on the merged change
 *   - every row of the verdict table, and when an undo is proposed
 *   - the audit file keeps one record per merge and survives a rewrite
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { auditLine, emptyChecks, findAudit, finished, guardsCheck, issueClosedCheck, issueKeyOf, mainGateCheck, needsRevert, readAudits, saveAudit, todaysGuards, verdictOf } = await import("../dist/merge-checks.js");

const NL = String.fromCharCode(10);
const diffOf = (file: string, removed: string, added: string) => [`diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`, "@@ -6 +6 @@", `-${removed}`, `+${added}`, ""].join(NL);
const SWALLOWED = diffOf("test/helpers/scripts/default-rejections.js", "  Promise.reject(new Error('x'));", "  Promise.reject(new Error('x')).catch(() => {});");
const LESSON = { id: "L001", title: "t", why: "it swallows a rejection that the test script raises on purpose", match: { files: "^test/", added: "[.]catch[(]" }, traps: [SWALLOWED], controls: [] };

/** SonarQube's answer about one issue, and the address that was asked. */
function sonar(issue: object | undefined, ok = true): { fetchFn: typeof fetch; asked: string[] } {
	const asked: string[] = [];
	const fetchFn = (async (url: string) => {
		asked.push(String(url));
		return { ok, status: ok ? 200 : 503, json: async () => ({ issues: issue ? [issue] : [] }) };
	}) as unknown as typeof fetch;
	return { fetchFn, asked };
}

const all = (state: string) => Object.fromEntries(["guards", "issueClosed", "mainGate", "testsReach", "purpose"].map((name) => [name, { state, detail: "" }]));

test("merge checks: an issue still open after the merge was analysed is a FAIL, and before that analysis NOT_RUN", async () => {
	assert.equal(issueKeyOf("sonar-AaKUA-pMi3wRhyAg8sdu"), "AaKUA-pMi3wRhyAg8sdu");
	assert.equal(issueKeyOf("pkg-async"), undefined);
	const open = sonar({ status: "OPEN" });
	assert.deepEqual(await issueClosedCheck("sonar-K1", true, open.fetchFn), { state: "FAIL", detail: "the issue is still OPEN after the merge was analysed" });
	assert.ok(open.asked[0].endsWith("/api/issues/search?issues=K1"));
	for (const covers of [false, undefined]) {
		const early = sonar({ status: "OPEN" });
		assert.deepEqual(await issueClosedCheck("sonar-K1", covers, early.fetchFn), { state: "NOT_RUN", detail: "SonarQube has not analysed the merge commit yet" });
		assert.equal(early.asked.length, 0);
	}
	assert.deepEqual(await issueClosedCheck("sonar-K1", true, sonar({ status: "CLOSED", resolution: "FIXED" }).fetchFn), { state: "PASS", detail: "SonarQube says CLOSED, FIXED" });
	assert.equal((await issueClosedCheck("sonar-K1", true, sonar({ status: "REOPENED" }).fetchFn)).state, "FAIL");
	assert.deepEqual(await issueClosedCheck("sonar-K1", true, sonar({ status: "RESOLVED", resolution: "WONTFIX" }).fetchFn), { state: "NOT_RUN", detail: "SonarQube says RESOLVED, WONTFIX" });
	assert.deepEqual(await issueClosedCheck("pkg-async", true, sonar(undefined).fetchFn), { state: "NOT_APPLICABLE", detail: "the job was not for a SonarQube issue" });
});

test("merge checks: SonarQube down or silent is NOT_RUN, never a pass", async () => {
	assert.deepEqual(await issueClosedCheck("sonar-K1", true, sonar({ status: "CLOSED", resolution: "FIXED" }, false).fetchFn), { state: "NOT_RUN", detail: "SonarQube answered 503" });
	assert.deepEqual(await issueClosedCheck("sonar-K1", true, sonar(undefined).fetchFn), { state: "NOT_RUN", detail: "SonarQube does not know the issue" });
	const down = (async () => { throw new Error("no network"); }) as unknown as typeof fetch;
	assert.deepEqual(await issueClosedCheck("sonar-K1", true, down), { state: "NOT_RUN", detail: "SonarQube could not be asked" });

	const snapshot = (status: string) => ({ analysedSha: "abcdef1234567890", newCode: { status, conditions: [] } });
	assert.deepEqual(mainGateCheck(snapshot("OK")), { state: "PASS", detail: "main's gate is green on abcdef1" });
	assert.deepEqual(mainGateCheck(snapshot("ERROR")), { state: "FAIL", detail: "main's gate is red on abcdef1" });
	assert.equal(mainGateCheck(snapshot("UNKNOWN")).state, "NOT_RUN");
	assert.deepEqual(mainGateCheck(undefined, "HTTP 500"), { state: "NOT_RUN", detail: "HTTP 500" });
	assert.equal(mainGateCheck(undefined).detail, "SonarQube gave no snapshot of main");
});

test("merge checks: today's guards and lessons are run on the merged change", () => {
	assert.deepEqual(guardsCheck(SWALLOWED, []), { state: "PASS", detail: "no guard and no lesson of today stops it" });
	assert.deepEqual(guardsCheck(SWALLOWED, [LESSON]), { state: "FAIL", detail: "a rule of today would stop it: lesson L001: it swallows a rejection that the test script raises on purpose" });
	const comment = diffOf("lib/a.js", "  // old words", "  // new words");
	assert.equal(todaysGuards(comment), "it changes no code, only comments");
	assert.equal(guardsCheck(comment, []).state, "FAIL");
	const down = diffOf("package.json", '    "async": "^3.2.6",', '    "async": "^3.2.3",');
	assert.match(guardsCheck(down, []).detail, /a rule of today would stop it: it moves async down from/);
	for (const none of [undefined, "", " "]) assert.deepEqual(guardsCheck(none, [LESSON]), { state: "NOT_RUN", detail: "the merged change could not be read" });
});

test("merge checks: every row of the verdict table, and when an undo is proposed", () => {
	const fail = { state: "FAIL", detail: "" };
	assert.equal(verdictOf(all("PASS")), "SOUND");
	assert.equal(verdictOf({ ...all("PASS"), issueClosed: { state: "NOT_APPLICABLE", detail: "" }, testsReach: { state: "NOT_APPLICABLE", detail: "" } }), "SOUND");
	assert.equal(verdictOf(emptyChecks()), "UNKNOWN");
	assert.equal(verdictOf({ ...all("PASS"), purpose: { state: "NOT_RUN", detail: "" } }), "UNKNOWN");
	// A red gate on main does not prove this merge caused it
	assert.equal(verdictOf({ ...all("PASS"), mainGate: fail }), "UNKNOWN");
	assert.equal(verdictOf({ ...all("PASS"), purpose: fail }), "SUSPECT");
	assert.equal(verdictOf({ ...all("PASS"), testsReach: fail }), "SUSPECT");
	assert.equal(verdictOf({ ...all("NOT_RUN"), testsReach: fail }), "SUSPECT");
	assert.equal(verdictOf({ ...all("PASS"), guards: fail }), "BAD");
	assert.equal(verdictOf({ ...all("NOT_RUN"), issueClosed: fail }), "BAD");
	assert.equal(verdictOf({ ...all("FAIL") }), "BAD");

	assert.equal(needsRevert({ ...all("PASS"), issueClosed: fail }), true);
	assert.equal(needsRevert({ ...all("PASS"), purpose: fail, testsReach: fail }), true);
	// One weak signal is only reported
	assert.equal(needsRevert({ ...all("PASS"), purpose: fail }), false);
	assert.equal(needsRevert({ ...all("PASS"), testsReach: fail }), false);
	assert.equal(needsRevert({ ...all("PASS"), mainGate: fail }), false);
	assert.equal(needsRevert(all("PASS")), false);
});

test("merge checks: the audit file keeps one record per merge", () => {
	const dir = mkdtempSync(join(tmpdir(), "nighttrace-audit-"));
	const audit = (repo: string, pr: number, more: object = {}) => ({ repo, pr, jobId: "sonar-K1", mergeSha: "a".repeat(40), title: "t", checks: emptyChecks(), verdict: "UNKNOWN", needsRevert: false, tries: 1, auditedAt: "", ...more });
	assert.deepEqual(readAudits(dir), []);
	saveAudit(dir, audit("vitatAkhil/ws", 7));
	saveAudit(dir, audit("vitatAkhil/ws", 6));
	saveAudit(dir, audit("vitatAkhil/winston", 6));
	saveAudit(dir, audit("vitatAkhil/ws", 7, { verdict: "BAD", checks: { ...emptyChecks(), issueClosed: { state: "FAIL", detail: "the issue is still OPEN after the merge was analysed" } } }));
	assert.deepEqual(readAudits(dir).map((a: { repo: string; pr: number; verdict: string }) => [a.repo, a.pr, a.verdict]), [["vitatAkhil/winston", 6, "UNKNOWN"], ["vitatAkhil/ws", 6, "UNKNOWN"], ["vitatAkhil/ws", 7, "BAD"]]);
	assert.equal(existsSync(join(dir, "merge-audit.json.tmp")), false);
	assert.ok(readFileSync(join(dir, "merge-audit.json"), "utf8").endsWith("]" + NL));
	assert.equal(findAudit(dir, "vitatAkhil/ws", 8), undefined);
	assert.equal(auditLine(findAudit(dir, "vitatAkhil/ws", 7)), "ws #7: BAD, the issue is still OPEN after the merge was analysed");
	assert.equal(auditLine(findAudit(dir, "vitatAkhil/ws", 6)), "ws #6: UNKNOWN, not run: guards, issueClosed, mainGate, testsReach, purpose");
	assert.equal(auditLine(audit("vitatAkhil/ws", 1, { verdict: "SOUND", checks: all("PASS") })), "ws #1: SOUND, every check that applies passed");

	assert.equal(finished(audit("r", 1)), false);
	assert.equal(finished(audit("r", 1, { tries: 3 })), true);
	assert.equal(finished(audit("r", 1, { checks: all("PASS") })), true);
	rmSync(dir, { recursive: true, force: true });
});
