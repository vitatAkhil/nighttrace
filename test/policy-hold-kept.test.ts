/**
 * README safety rule: a fix that Tirion's permission policy would ask a person about is not merged by NightTrace.
 * The Checker kept that hold, but the Reviewer never read it and could merge the pull request. It reads it now.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { keptPolicyHold, POLICY_DIR } from "../dist/policy-opinion.js";

function nightWith(jobId: string, record: object): string {
	const nightDir = mkdtempSync(join(tmpdir(), "policy-hold-"));
	mkdirSync(join(nightDir, POLICY_DIR));
	writeFileSync(join(nightDir, POLICY_DIR, `${jobId}.json`), JSON.stringify(record));
	return nightDir;
}

test("the hold the Checker kept for a job is found again", () => {
	const hold = "Tirion's permission policy would ask a person before a change to .github/workflows/ci.yml (Ask)";
	const nightDir = nightWith("sonar-A1", { files: 1, allowed: 0, notAnswered: 0, asks: [], hold });
	assert.equal(keptPolicyHold(nightDir, "sonar-A1"), hold);
});

test("a job without a hold, or without a record, has none", () => {
	const nightDir = nightWith("pkg-glob", { files: 2, allowed: 2, notAnswered: 0, asks: [] });
	assert.equal(keptPolicyHold(nightDir, "pkg-glob"), undefined);
	assert.equal(keptPolicyHold(nightDir, "pkg-other"), undefined);
	assert.equal(keptPolicyHold(mkdtempSync(join(tmpdir(), "policy-none-")), "pkg-glob"), undefined);
});
