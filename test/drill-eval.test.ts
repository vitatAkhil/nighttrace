/**
 * The guard drill as an Omega evaluation suite (src/drill-eval.ts).
 *   - on this build Omega's WorkflowEvalRunner passes all 22 cases
 *   - a guard that stops nothing, a guard that refuses everything and a check that throws fail their case
 *   - before a night the result is saved and logged, and a failed evaluation stops the night
 *   - verify passes the saved result and names a failed one, a wrong number of cases and a file it cannot read
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "nighttrace-drill-eval-"));
process.env.NIGHTTRACE_RUNS_DIR = join(root, "log");
const { DRILL_CASES, drillBeforeNight } = await import("../dist/drill.js");
const { DRILL_EVAL_FILE, checkDrillEval, drillEvalSummary, drillSuite, evalBeforeNight, guardWorkflow, runDrillEval } = await import("../dist/drill-eval.js");

const trap = (id: string, check: () => string | undefined) => ({ id, kind: "trap", title: id, from: "a test", check });
const control = (id: string, check: () => string | undefined) => ({ id, kind: "control", title: id, from: "a test", check });

test("drill eval: on this build Omega's evaluation runner passes every case of the drill", async () => {
	const result = await runDrillEval();
	assert.deepEqual(result, { suite: "nighttrace-guard-drill", workflow: "nighttrace-guards", passed: true, score: 1, cases: 22, passedCases: 22, failedCases: 0, wrong: [] });
	assert.equal(drillEvalSummary(result), "guard evaluation passed: 22 of 22 cases passed in Omega's evaluation runner");
	const suite = drillSuite(DRILL_CASES);
	assert.equal(suite.passThreshold, 1);
	assert.deepEqual(suite.cases[0].judges?.[1].params, { ids: ["stopped"] });
	assert.deepEqual(suite.cases[suite.cases.length - 1].judges?.[1].params, { ids: ["allowed"] });
	assert.equal(guardWorkflow().id, "nighttrace-guards");
});

test("drill eval: a guard that stops nothing, a guard that refuses everything and a check that throws fail their case", async () => {
	const result = await runDrillEval([
		trap("good-trap", () => "stopped for a reason"),
		trap("open-trap", () => undefined),
		control("good-control", () => undefined),
		control("shut-control", () => "refused"),
		trap("broken", () => { throw new Error("the guard broke"); }),
	]);
	assert.equal(result.passed, false);
	assert.deepEqual(result.wrong, ["open-trap", "shut-control", "broken"]);
	assert.equal(result.passedCases, 2);
	assert.equal(result.failedCases, 3);
	assert.equal(drillEvalSummary(result), "guard evaluation failed: 2 of 5 cases passed in Omega's evaluation runner; wrong: open-trap, shut-control, broken");
	await assert.rejects(runDrillEval([]));
	assert.equal(await evalBeforeNight(join(root, "night-empty"), undefined, []), undefined);
});

test("drill eval: before a night the result is saved and logged, and a failed evaluation stops the night", async () => {
	const dir = join(root, "night-a");
	assert.equal(await drillBeforeNight(dir), undefined);
	assert.equal(await evalBeforeNight(dir), undefined);
	assert.equal(JSON.parse(readFileSync(join(dir, DRILL_EVAL_FILE), "utf8")).passedCases, 22);
	assert.ok(readFileSync(join(root, "log", "night-shift.log"), "utf8").includes("guard evaluation passed: 22 of 22 cases passed in Omega's evaluation runner"));
	assert.equal(checkDrillEval("night-a", dir).result, "PASS");
	assert.ok(checkDrillEval("night-a", dir).detail.includes("22 of 22 guard cases passed in Omega's evaluation runner (suite nighttrace-guard-drill, workflow nighttrace-guards)"));

	const bad = join(root, "night-b");
	const stop = await evalBeforeNight(bad, undefined, [trap("open-trap", () => undefined)]);
	assert.equal(stop, "guard evaluation failed: 0 of 1 cases passed in Omega's evaluation runner; wrong: open-trap. Omega's evaluation of the guards did not pass.");
	assert.equal(checkDrillEval("night-b", bad).result, "FAIL");
	assert.ok(checkDrillEval("night-b", bad).detail.includes("the evaluation did not pass (wrong: open-trap)"));

	assert.equal(await evalBeforeNight(join(root, "night-off"), "off"), undefined);
	assert.equal(checkDrillEval("night-off", join(root, "night-off")).result, "FAIL");
});

test("drill eval: verify names a saved result with fewer cases than the drill", async () => {
	const dir = join(root, "night-c");
	await drillBeforeNight(dir);
	await evalBeforeNight(dir, undefined, [trap("good-trap", () => "stopped")]);
	const check = checkDrillEval("night-c", dir);
	assert.equal(check.result, "FAIL");
	assert.ok(check.detail.includes("the evaluation has 1 case(s), the drill has 22"));
	writeFileSync(join(dir, DRILL_EVAL_FILE), "this is not JSON");
	assert.ok(checkDrillEval("night-c", dir).detail.includes("the saved evaluation cannot be read"));
	rmSync(root, { recursive: true, force: true });
});
