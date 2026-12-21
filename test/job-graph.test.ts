/**
 * The graph of a job's Omega workflow (src/job-graph.ts), run through src/job-workflow.ts.
 *   - three named ends: merged and waits by Omega's decision step, stopped by Omega's error route
 *   - an error in a push or gate step is retried once by Omega; a job that stops is never retried
 *   - Omega's step hooks give the step times, and the steps go to the night's job trace
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileOmegaDurableTaskJournalStore } from "@future-agi/omega-core";

const { JOB_ENDS, JOB_TRACE_FILE, RETRY_STEPS, endOf, retryBackoffMs, stepTimer, timesText } = await import("../dist/job-graph.js");
const { JOB_JOURNAL_FILE, runJobWorkflow } = await import("../dist/job-workflow.js");

const STEPS = ["branch", "fix", "test", "guard", "push", "gate"];

/** A night folder inside a runs folder that also takes the night log. */
function night() {
	const runs = mkdtempSync(join(tmpdir(), "nighttrace-jobgraph-"));
	process.env.NIGHTTRACE_RUNS_DIR = runs;
	const nightDir = join(runs, "night9");
	const statuses = async () => (await new FileOmegaDurableTaskJournalStore(join(nightDir, JOB_JOURNAL_FILE)).list()).map((r) => r.status);
	const done = () => {
		delete process.env.NIGHTTRACE_RUNS_DIR;
		rmSync(runs, { recursive: true, force: true });
	};
	return { runs, nightDir, statuses, done };
}

test("job graph: a merged job ends at merged, any other finished job at waits, and the night log has the end and the step times", async () => {
	const { runs, nightDir, done } = night();
	try {
		const merged = await runJobWorkflow({ nightDir, jobId: "sonar-1", steps: STEPS, runStep: async () => true, jobStatus: () => "merged" });
		assert.equal(merged.end, "merged");
		assert.equal(merged.omega, "succeeded");
		assert.deepEqual(Object.keys(merged.times), STEPS);
		const waits = await runJobWorkflow({ nightDir, jobId: "sonar-2", steps: STEPS, runStep: async () => true, jobStatus: () => "ready-for-review" });
		assert.equal(waits.end, "waits");
		const log = readFileSync(join(runs, "night-shift.log"), "utf8");
		assert.match(log, /Jobs, sonar-1: Omega job graph ended at merged; step times: branch [0-9]+ s, fix [0-9]+ s, test [0-9]+ s, guard [0-9]+ s, push [0-9]+ s, gate [0-9]+ s/);
		assert.match(log, /Jobs, sonar-2: Omega job graph ended at waits; /);
		assert.equal(existsSync(join(nightDir, JOB_TRACE_FILE)), true);
		assert.ok(readFileSync(join(nightDir, JOB_TRACE_FILE), "utf8").includes("job-gate"), "the trace names the job steps");
	} finally {
		done();
	}
});

test("job graph: a job that stops leaves by the error route to stopped, and is not retried even at a retry step", async () => {
	const { nightDir, statuses, done } = night();
	try {
		const seen: string[] = [];
		const result = await runJobWorkflow({ nightDir, jobId: "sonar-3", steps: STEPS, retryMs: 0, runStep: async (step: string) => { seen.push(step); return step !== "gate"; } });
		assert.equal(result.end, "stopped");
		assert.equal(result.stoppedAt, "gate");
		assert.equal(seen.filter((step) => step === "gate").length, 1);
		assert.deepEqual(await statuses(), ["succeeded", "succeeded", "succeeded", "succeeded", "succeeded", "failed"]);
	} finally {
		done();
	}
});

test("job graph: an error in a push step is retried once by Omega, and the job goes on", async () => {
	const { nightDir, statuses, done } = night();
	try {
		const seen: string[] = [];
		const result = await runJobWorkflow({
			nightDir, jobId: "sonar-4", steps: STEPS, retryMs: 0, jobStatus: () => "merged",
			runStep: async (step: string) => {
				seen.push(step);
				if (step === "push" && seen.filter((s) => s === "push").length === 1) throw new Error("GitHub did not answer");
				return true;
			},
		});
		assert.deepEqual(seen, ["branch", "fix", "test", "guard", "push", "push", "gate"]);
		assert.deepEqual(result.ran, STEPS);
		assert.equal(result.end, "merged");
		assert.equal(result.stoppedAt, undefined);
		assert.equal((await statuses()).filter((s) => s === "failed").length, 1);
	} finally {
		done();
	}
});

test("job graph: an error that comes back after the one retry comes out of the job, and a step outside the retry list is not retried", async () => {
	const { nightDir, done } = night();
	try {
		const boom = new Error("SonarQube is down");
		const seen: string[] = [];
		const twice = runJobWorkflow({ nightDir, jobId: "sonar-5", steps: STEPS, retryMs: 0, runStep: async (step: string) => { seen.push(step); if (step === "gate") throw boom; return true; } });
		await assert.rejects(twice, (error) => error === boom);
		assert.equal(seen.filter((step) => step === "gate").length, 2);
		const fixes: string[] = [];
		const once = runJobWorkflow({ nightDir, jobId: "sonar-6", steps: STEPS, retryMs: 0, runStep: async (step: string) => { fixes.push(step); if (step === "fix") throw boom; return true; } });
		await assert.rejects(once, (error) => error === boom);
		assert.deepEqual(fixes, ["branch", "fix"]);
	} finally {
		done();
	}
});

test("job graph: the small parts: the ends, the retry wait, the timer and its text", () => {
	assert.deepEqual([...JOB_ENDS], ["merged", "waits", "stopped"]);
	assert.deepEqual(RETRY_STEPS, ["push", "gate"]);
	assert.equal(endOf(["input", "branch", "stopped"]), "stopped");
	assert.equal(endOf(["input", "branch"]), undefined);
	assert.equal(endOf([]), undefined);
	assert.equal(retryBackoffMs(undefined), 5000);
	assert.equal(retryBackoffMs("0"), 0);
	assert.equal(retryBackoffMs("250"), 250);
	assert.equal(retryBackoffMs("999999"), 30000);
	assert.equal(retryBackoffMs("-1"), 5000);
	assert.equal(retryBackoffMs("soon"), 5000);
	let clock = 1000;
	const timer = stepTimer(() => clock);
	timer.hooks.beforeToolNode({ node: { id: "fix" } });
	clock = 43400;
	timer.hooks.afterToolNode({ node: { id: "fix" } });
	timer.hooks.afterToolNode({ node: { id: "never-started" } });
	timer.hooks.beforeToolNode({ node: { id: "fix" } });
	clock = 44400;
	timer.hooks.afterToolNode({ node: { id: "fix" } });
	assert.deepEqual(timer.times, { fix: 43400, "never-started": 0 });
	assert.equal(timesText(timer.times), "fix 43 s, never-started 0 s");
	assert.equal(timesText({}), "no step ran");
});
