/**
 * The Scout's three test runs get the same time limit as the Fixer's (10 minutes), and a run that is
 * stopped at the limit is named so in the night log instead of "failed".
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Keep these tests away from the real runs/night-shift.log
process.env.NIGHTTRACE_RUNS_DIR = mkdtempSync(join(tmpdir(), "nighttrace-scout-limit-"));

test("a test run has ten minutes, and the log names a run that was stopped at the limit", async () => {
	const { runWord, TEST_TIMEOUT_MS } = await import("../dist/agents/scout.js");
	assert.equal(TEST_TIMEOUT_MS, 600000);
	assert.equal(runWord(0), "passed");
	assert.equal(runWord(1), "failed");
	assert.equal(runWord(143), "stopped at the time limit");
});

test("a run longer than the limit is stopped, and three stopped runs are not flaky", async () => {
	const { runTestsThreeTimes } = await import("../dist/agents/scout.js");
	const started = Date.now();
	const flaky = await runTestsThreeTimes(process.cwd(), ["sleep", "20"], 300);
	assert.equal(flaky.length, 0);
	assert.ok(Date.now() - started < 15000, "each run stopped at its limit");
});