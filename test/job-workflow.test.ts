/**
 * One Omega workflow per job (src/job-workflow.ts).
 *   - every step runs once, in order, and Omega's journal holds one record per step
 *   - a job that stops ends at that step: Omega records it as failed and runs no later step
 *   - an error inside a step comes out again; a workflow that cannot run never loses a job; off runs the steps directly
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileOmegaDurableTaskJournalStore, isOmegaDurableTaskJournalRecord } from "@future-agi/omega-core";

const { JOB_JOURNAL_FILE, jobRunId, jobWorkflowOn, runJobWorkflow } = await import("../dist/job-workflow.js");

const STEPS = ["branch", "fix", "test", "guard", "push", "gate"];

// The job graph writes one line per job to the night log. Keep these tests' lines out of the repository's own log.
const LOG_DIR = mkdtempSync(join(tmpdir(), "nighttrace-jobwf-log-"));
process.env.NIGHTTRACE_RUNS_DIR = LOG_DIR;

/** A night folder, and the records Omega's own store reads back from its job journal. */
function night() {
	const runs = mkdtempSync(join(tmpdir(), "nighttrace-jobwf-"));
	const nightDir = join(runs, "night9");
	const records = async () => (await new FileOmegaDurableTaskJournalStore(join(nightDir, JOB_JOURNAL_FILE)).list()).filter((r) => isOmegaDurableTaskJournalRecord(r));
	return { runs, nightDir, records };
}

test("job workflow: every step runs once and in order, and Omega's journal holds one succeeded record per step", async () => {
	const { runs, nightDir, records } = night();
	try {
		const seen: string[] = [];
		const result = await runJobWorkflow({ nightDir, jobId: "sonar-1", steps: STEPS, runStep: async (step: string) => { seen.push(step); return true; }, now: () => 42 });
		assert.deepEqual(seen, STEPS);
		assert.deepEqual({ ...result, times: undefined }, { ran: STEPS, stoppedAt: undefined, omega: "succeeded", runId: "night9-job-sonar-1-42", end: "waits", times: undefined });
		const all = await records();
		assert.equal(all.length, 6);
		assert.deepEqual([...new Set(all.map((r) => r.taskId))], ["night9-job-sonar-1-42"]);
		assert.deepEqual([...new Set(all.map((r) => r.status))], ["succeeded"]);
		assert.equal(jobRunId("/x/runs/night5", "pkg-a", 7), "night5-job-pkg-a-7");
	} finally {
		rmSync(runs, { recursive: true, force: true });
	}
});

test("job workflow: a job that stops ends at that step, which Omega records as failed, and no later step runs", async () => {
	const { runs, nightDir, records } = night();
	try {
		const seen: string[] = [];
		const result = await runJobWorkflow({ nightDir, jobId: "sonar-2", steps: STEPS, runStep: async (step: string) => { seen.push(step); return step !== "guard"; }, now: () => 1 });
		assert.deepEqual(seen, ["branch", "fix", "test", "guard"]);
		assert.deepEqual(result.ran, ["branch", "fix", "test", "guard"]);
		assert.equal(result.stoppedAt, "guard");
		assert.equal(result.omega, "succeeded");
		assert.equal(result.end, "stopped");
		const all = await records();
		assert.equal(all.filter((r) => r.status === "succeeded").length, 3);
		assert.equal(all.filter((r) => r.status === "failed").length, 1);
		assert.equal(all.length, 4);
	} finally {
		rmSync(runs, { recursive: true, force: true });
	}
});

test("job workflow: a start after a kill hands over only the steps that are left, as a new run in the same journal", async () => {
	const { runs, nightDir, records } = night();
	try {
		const go = async () => true;
		await runJobWorkflow({ nightDir, jobId: "sonar-3", steps: ["branch", "fix"], runStep: go, now: () => 1 });
		const second = await runJobWorkflow({ nightDir, jobId: "sonar-3", steps: ["test", "guard", "push", "gate"], runStep: go, now: () => 2 });
		assert.deepEqual(second.ran, ["test", "guard", "push", "gate"]);
		const all = await records();
		assert.equal(all.length, 6);
		assert.deepEqual([...new Set(all.map((r) => r.taskId))], ["night9-job-sonar-3-1", "night9-job-sonar-3-2"]);
	} finally {
		rmSync(runs, { recursive: true, force: true });
	}
});

test("job workflow: an error inside a step comes out again as the same error", async () => {
	const { runs, nightDir } = night();
	try {
		const boom = new Error("git is gone");
		const seen: string[] = [];
		const run = runJobWorkflow({ nightDir, jobId: "sonar-4", steps: STEPS, runStep: async (step: string) => { seen.push(step); if (step === "fix") throw boom; return true; } });
		await assert.rejects(run, (error) => error === boom);
		assert.deepEqual(seen, ["branch", "fix"]);
	} finally {
		rmSync(runs, { recursive: true, force: true });
	}
});

test("job workflow: off runs the steps directly with no journal, stops where the job stops, and no steps means nothing to do", async () => {
	const { runs, nightDir } = night();
	try {
		const seen: string[] = [];
		const result = await runJobWorkflow({ nightDir, jobId: "sonar-5", steps: STEPS, setting: "off", runStep: async (step: string) => { seen.push(step); return step !== "test"; } });
		assert.deepEqual(result, { ran: ["branch", "fix", "test"], stoppedAt: "test", omega: "off" });
		assert.deepEqual(seen, ["branch", "fix", "test"]);
		assert.equal(existsSync(join(nightDir, JOB_JOURNAL_FILE)), false);
		assert.deepEqual(await runJobWorkflow({ nightDir, jobId: "sonar-5", steps: [], runStep: async () => true }), { ran: [], stoppedAt: undefined, omega: "off" });
		assert.equal(jobWorkflowOn("off"), false);
		assert.equal(jobWorkflowOn("on"), true);
		assert.equal(jobWorkflowOn(undefined), true);
	} finally {
		rmSync(runs, { recursive: true, force: true });
	}
});

test("job workflow: when Omega cannot run the workflow, the steps still run and the night log says so", async () => {
	const { runs } = night();
	process.env.NIGHTTRACE_RUNS_DIR = runs;
	try {
		writeFileSync(join(runs, "a-file"), "not a folder");
		const seen: string[] = [];
		const result = await runJobWorkflow({ nightDir: join(runs, "a-file"), jobId: "sonar-6", steps: ["branch", "fix"], runStep: async (step: string) => { seen.push(step); return true; } });
		assert.deepEqual(seen, ["branch", "fix"]);
		assert.deepEqual(result.ran, ["branch", "fix"]);
		assert.equal(result.omega, "direct");
		assert.match(readFileSync(join(runs, "night-shift.log"), "utf8"), /Jobs, sonar-6: Omega's job workflow ended early [(].*[)], so the steps that did not run are run directly/);
	} finally {
		process.env.NIGHTTRACE_RUNS_DIR = LOG_DIR;
		rmSync(runs, { recursive: true, force: true });
	}
});

test("verify: the job workflows check reads the job journal back through Omega's store and counts the steps", async () => {
	const { checkJobJournal, verifyNight } = await import("../dist/verify.js");
	const { runs, nightDir } = night();
	try {
		assert.equal((await verifyNight(runs, "night9")).some((c: { name: string }) => c.name === "Omega job workflows"), false);
		await runJobWorkflow({ nightDir, jobId: "sonar-1", steps: STEPS, runStep: async () => true, now: () => 1 });
		await runJobWorkflow({ nightDir, jobId: "sonar-2", steps: STEPS, runStep: async (step: string) => step !== "test", now: () => 2 });
		const check = await checkJobJournal("night9", nightDir);
		assert.equal(check.result, "PASS");
		assert.equal(check.detail, "2 job workflow run(s), 9 job step(s) read back by Omega's store: 8 finished, 1 where a job stopped, 0 cut off by a kill; every job step that the saved state says is done has a record");
		assert.equal((await verifyNight(runs, "night9")).at(-1)?.name, "Omega job workflows");
		writeFileSync(join(nightDir, JOB_JOURNAL_FILE), "");
		assert.equal((await checkJobJournal("night9", nightDir)).result, "FAIL");
	} finally {
		rmSync(runs, { recursive: true, force: true });
	}
});
