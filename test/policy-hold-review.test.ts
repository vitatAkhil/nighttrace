/**
 * One whole round of the Reviewer on a pull request that Tirion's permission policy holds for a person.
 * Everything else is green: the gate, the analysed commit and the Checker's record. It must still not be merged,
 * and Tirion is not asked, because no answer could lift the hold.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "policy-hold-review-"));
const at = (name: string) => join(dir, name);
Object.assign(process.env, { NIGHTTRACE_RUNS_DIR: dir, TARGET_REPO: "vitatAkhil/ws", SONAR_PROJECT_KEY: "test", AUTO_MERGE: "low-risk", GH_BIN: at("gh"), TIRION_BIN: at("tirion") });
const { reviewOpenPrs } = await import("../dist/agents/reviewer.js");

const SHA = "a".repeat(40);
const HOLD = "Tirion's permission policy would ask a person before a change to lib/a.js (Ask)";
const lines = (...all: string[]) => all.join(String.fromCharCode(10));
const json = (name: string, value: unknown) => writeFileSync(at(name), JSON.stringify(value));
const script = (name: string, ...body: string[]) => { writeFileSync(at(name), lines("#!/bin/sh", `cd "${dir}"`, ...body)); chmodSync(at(name), 0o755); };

test("a pull request with a policy hold is left for a person, and Tirion is not asked", async (t) => {
	t.mock.method(globalThis, "fetch", async () => ({ ok: true, json: async () => ({ pullRequests: [{ key: "7", commit: { sha: SHA } }] }) }));
	mkdirSync(at("jobs"));
	mkdirSync(at("policy"));
	json("prs.json", [{ number: 7, headRefName: "nighttrace/sonar-A1", headRefOid: SHA, title: "a fix", isDraft: true }]);
	json("view.json", { statusCheckRollup: [{ name: "SonarCloud Code Analysis", conclusion: "SUCCESS" }] });
	json("jobs/sonar-A1.job.json", { evidence: { sha: SHA, tests: { runs: 3, passed: 3 }, guard: "PASS", sonar: "PASS", checkedAt: "2026-12-22T10:00:00Z" } });
	json("policy/sonar-A1.json", { files: 1, allowed: 0, notAnswered: 0, asks: [], hold: HOLD });
	writeFileSync(at("diff.txt"), lines("diff --git a/lib/a.js b/lib/a.js", "--- a/lib/a.js", "+++ b/lib/a.js", "@@ -1 +1 @@", "-const a = 1", "+const a = 2", ""));
	script("gh", 'echo "$*" >> calls.txt', 'case "$2" in', "list) cat prs.json ;;", "view) cat view.json ;;", "diff) cat diff.txt ;;", "esac");
	script("tirion", "touch asked.txt");

	assert.deepEqual(await reviewOpenPrs(dir, dir), { merged: 0, closed: 0, kept: 1 });
	const calls = readFileSync(at("calls.txt"), "utf8");
	assert.ok(calls.includes(`NightTrace Reviewer left this for a person: ${HOLD}.`));
	assert.ok(!calls.includes("pr merge"));
	assert.equal(existsSync(at("asked.txt")), false);
});