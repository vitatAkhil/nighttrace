/**
 * Who may do what (src/access.ts) and verify's check of the audit log (src/verify-audit.ts).
 *   - the policy: the Fixer may only change a branch, the Checker pushes, opens and merges, the Reviewer merges
 *   - every decision, allowed or denied, is in the night's audit log, and a second process continues the chain
 *   - verify passes a whole chain and names a changed entry, a merge without a decision and a grant the policy lacks
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "nighttrace-access-"));
process.env.NIGHTTRACE_RUNS_DIR = join(root, "log");
const { AUDIT_FILE, allowed, chainBreak, decide, decisions, readAudit } = await import("../dist/access.js");
const { auditProblems, checkAudit, granted } = await import("../dist/verify-audit.js");

/** A night folder with one job card. */
function night(name: string, status = "merged"): string {
	const dir = join(root, name);
	mkdirSync(join(dir, "jobs"), { recursive: true });
	writeFileSync(join(dir, "jobs", "job-1.job.json"), JSON.stringify({ id: "job-1", status }));
	return dir;
}

test("access: each agent may do its own actions and nothing else", () => {
	const may = (actor: string, action: string, resource: string) => decide(actor, action, resource, "7", "job-1").decision;
	assert.equal(may("Fixer", "change", "branch"), "allow");
	assert.equal(may("Fixer", "push", "branch"), "deny");
	assert.equal(may("Fixer", "merge", "pull-request"), "deny");
	assert.equal(may("Checker", "push", "branch"), "allow");
	assert.equal(may("Checker", "open", "pull-request"), "allow");
	assert.equal(may("Checker", "merge", "pull-request"), "allow");
	assert.equal(may("Checker", "change", "branch"), "deny");
	assert.equal(may("Reviewer", "merge", "pull-request"), "allow");
	assert.equal(may("Reviewer", "push", "branch"), "deny");
	assert.equal(may("Scout", "merge", "pull-request"), "deny");
	assert.match(decide("Fixer", "merge", "pull-request", "7", "job-1").reasons.join(" "), /default deny/);
});

test("access: every decision is in the audit log, and a second process continues the chain", async () => {
	const dir = night("chain");
	assert.equal(await allowed(dir, "Checker", "push", "branch", "nighttrace/job-1", "job-1"), true);
	assert.equal(await allowed(dir, "Fixer", "merge", "pull-request", "7", "job-1"), false);
	const more = "const { allowed } = await import(process.argv[1]); console.log(await allowed(process.argv[2], 'Checker', 'merge', 'pull-request', '7', 'job-1'));";
	const out = execFileSync(process.execPath, ["--input-type=module", "-e", more, join(import.meta.dirname, "..", "dist", "access.js"), dir], { encoding: "utf8", env: process.env });
	assert.equal(out.trim(), "true");

	const entries = readAudit(dir);
	assert.equal(chainBreak(entries), undefined);
	assert.deepEqual(decisions(entries).map((d: { actor: string; action: string; decision: string }) => `${d.actor} ${d.action} ${d.decision}`), ["Checker push allow", "Fixer merge deny", "Checker merge allow"]);
	assert.equal(entries[2].previousHash, entries[1].hash);
	assert.ok(readFileSync(join(root, "log", "night-shift.log"), "utf8").includes("Fixer, job-1: not allowed to merge pull-request 7 (Omega access policy"));

	const check = checkAudit("chain", dir);
	assert.equal(check.result, "PASS");
	assert.ok(check.detail.includes("3 decision(s) of Omega's access policy in one hash chain, 1 of them denied; 1 merged job(s)"));
	assert.deepEqual(readAudit(join(root, "no-such-night")), []);
});

test("access: verify names a changed entry, a merge without a decision and a grant the policy lacks", async () => {
	const dir = night("changed");
	await allowed(dir, "Fixer", "merge", "pull-request", "7", "job-1");
	assert.equal(checkAudit("changed", dir).result, "FAIL");
	assert.match(checkAudit("changed", dir).detail, /job-1 is merged on its card, and the audit log has no allowed merge for it/);

	const file = join(dir, AUDIT_FILE);
	writeFileSync(file, readFileSync(file, "utf8").replace('"deny"', '"allow"'));
	const changed = checkAudit("changed", dir);
	assert.equal(changed.result, "FAIL");
	assert.match(changed.detail, /the hash chain is broken/);
	assert.match(changed.detail, /Fixer was allowed to merge a pull-request, which the policy does not grant/);

	writeFileSync(file, "this is not JSON");
	assert.match(checkAudit("changed", dir).detail, /the audit log cannot be read/);

	assert.equal(granted({ actor: "Reviewer", action: "merge", resource: "pull-request", id: "7", decision: "allow", job: "job-1" }), true);
	assert.equal(granted({ actor: "Nobody", action: "merge", resource: "pull-request", id: "7", decision: "allow", job: "job-1" }), false);
	assert.deepEqual(auditProblems([], []), []);
});

test("access: the test folder is removed", () => {
	rmSync(root, { recursive: true, force: true });
	assert.equal(existsSync(root), false);
});
