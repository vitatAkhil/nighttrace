/**
 * Job evidence: the Morning Brief counts a fix as verified only from what the Checker saw on the exact commit,
 * never from the job's status (an audit of PRs #31 and #32 found the Brief counted merged and waiting jobs as verified).
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const runs = mkdtempSync(join(tmpdir(), "nighttrace-evidence-"));
process.env.NIGHTTRACE_RUNS_DIR = runs;
process.env.TARGET_REPO = "owner/repo";

const { jobEvidence, verifiedByEvidence } = await import("../dist/evidence.js");
const { buildBrief } = await import("../dist/brief.js");

const SHA = "c05fac91262750964948c95eb4db777b42c200b6";
const three = [{ passed: true }, { passed: true }, { passed: true }];

test("jobEvidence keeps what the Checker saw; a check that did not run is never a pass", () => {
	const e = jobEvidence(SHA, three, true, "OK", () => new Date("2026-12-21T01:00:00Z"));
	assert.deepEqual(e, { sha: SHA, tests: { runs: 3, passed: 3 }, guard: "PASS", sonar: "PASS", checkedAt: "2026-12-21T01:00:00.000Z" });
	assert.equal(jobEvidence(SHA, three, true, "ERROR").sonar, "FAIL");
	assert.equal(jobEvidence(SHA, three, true, "NOT_READY").sonar, "NOT_RUN");
	assert.equal(jobEvidence(SHA, three, false, "OK").guard, "FAIL");
});

test("verified only with 3 passing runs, the guard and the gate on a known commit", () => {
	assert.equal(verifiedByEvidence(jobEvidence(SHA, three, true, "OK")), true);
	assert.equal(verifiedByEvidence(undefined), false);
	assert.equal(verifiedByEvidence(jobEvidence("", three, true, "OK")), false, "no commit");
	assert.equal(verifiedByEvidence(jobEvidence(SHA, three.slice(0, 2), true, "OK")), false, "only 2 runs");
	assert.equal(verifiedByEvidence(jobEvidence(SHA, [...three.slice(0, 2), { passed: false }], true, "OK")), false, "a failed run");
	assert.equal(verifiedByEvidence(jobEvidence(SHA, three, true, "NOT_READY")), false, "the gate was not read");
	assert.equal(verifiedByEvidence(jobEvidence(SHA, three, false, "OK")), false, "the guard failed");
});


test("the Brief counts verified fixes and passed gates from evidence, never from the job's status", () => {
	const night = join(runs, "n-evidence");
	mkdirSync(join(night, "jobs"), { recursive: true });
	const jobs = [
		{ id: "merged-no-evidence", title: "a", status: "merged", prNumber: 1 },
		{ id: "waiting-no-evidence", title: "b", status: "ready-for-review", prNumber: 2 },
		{ id: "two-runs", title: "c", status: "ready-for-review", prNumber: 3, evidence: jobEvidence(SHA, three.slice(0, 2), true, "OK") },
		{ id: "full", title: "d", status: "merged", prNumber: 4, evidence: jobEvidence(SHA, three, true, "OK") },
	];
	for (const j of jobs) writeFileSync(join(night, "jobs", `${j.id}.job.json`), JSON.stringify(j));
	const b = buildBrief(night, [], []);
	assert.equal(b.verified, 1, "only the job with full evidence");
	assert.equal(b.gatePassed, 2, "PRs whose evidence shows SonarQube's gate passed");
	assert.equal(b.merged, 2, "merging is still read from the job's status and the Reviewer");
});

test("the Checker keeps the evidence when the gate passes, before the merge rule", () => {
	const jobs = readFileSync("src/agents/jobs.ts", "utf8");
	const ok = jobs.indexOf("// Gate is OK");
	const keep = jobs.indexOf('job.evidence = jobEvidence(checkedSha, checkedRuns, true, "OK");');
	const rule = jobs.indexOf("const autoMerge = getAutoMerge();");
	assert.ok(ok !== -1 && ok < keep && keep < rule, "evidence is kept right after the gate passed");
	assert.ok(jobs.includes("checkedSha = newSha;"), "after a gate fix the evidence is about the new commit");
});
