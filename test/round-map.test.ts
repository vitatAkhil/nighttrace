/**
 * The jobs of a round as children of the round's Omega map step (src/round-map.ts).
 *   - the queue lists the jobs with work, and the map step runs the Jobs tool once per job, in order
 *   - a real kill: a second process is killed in the middle of the second job; the resume runs only the
 *     jobs that did not finish, and the saved checkpoint is the round's, never a child's
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentWorkflowRunner, InMemoryTraceSink, OmegaRuntime, ProviderRegistry, ToolRegistry, tool } from "@future-agi/omega-core";

const { JOB_CHILDREN_DIR, JOB_CHILD_WORKFLOW, createMapRoundWorkflow, createQueueTool, mapRunnerOptions, roundMapOn, startEpoch, workJobIds } = await import("../dist/round-map.js");
const { createCheckpointSaver } = await import("../dist/checkpoint.js");
const { recordStart } = await import("../dist/starts.js");

const JOBS = { a: { status: "queued" }, b: {}, c: { status: "in-progress" }, d: { status: "merged" }, e: { status: "gave-up" } };

/** A night folder with a state file. */
function night(extra: object = {}) {
	const runs = mkdtempSync(join(tmpdir(), "nighttrace-roundmap-"));
	const nightDir = join(runs, "night9");
	mkdirSync(nightDir, { recursive: true });
	writeFileSync(join(nightDir, "state.json"), JSON.stringify({ step: "jobs", target: "/tmp/t", jobs: JOBS, ...extra }));
	return { runs, nightDir };
}

/** A runner for the map round with stand-in tools. The stand-in Jobs tool notes each call, and can stop the process. */
function roundRunner(nightDir: string, epochId: string, killAt?: string) {
	const calls: string[] = [];
	const note = (line: string) => { calls.push(line); appendFileSync(join(nightDir, "calls.log"), `${epochId} ${line} `); };
	const tools = new ToolRegistry();
	for (const name of ["scout", "lead", "review", "audit-merges", "receipts", "approvals"]) {
		tools.register(tool({ name, description: name, inputSchema: {}, execute: async () => { note(name); return { status: "ok" }; } }));
	}
	tools.register(createQueueTool(nightDir));
	tools.register(tool({
		name: "jobs", description: "jobs", inputSchema: {},
		execute: async (input: { mapJobId?: string }) => {
			note(`job:${input.mapJobId}`);
			if (input.mapJobId === killAt) process.kill(process.pid, "SIGKILL");
			return { status: "ok", jobCount: 1 };
		},
	}));
	const runner = new AgentWorkflowRunner({
		runtime: new OmegaRuntime({ tools, providers: new ProviderRegistry(), trace: new InMemoryTraceSink() }),
		...mapRunnerOptions(nightDir, "night9-round-1", epochId),
		onEvent: createCheckpointSaver(nightDir),
	});
	return { runner, calls };
}

test("round map: the queue lists the jobs with work, in order, and keeps to the one job of a one-job night", () => {
	const { runs, nightDir } = night();
	try {
		assert.deepEqual(workJobIds(nightDir), ["a", "b", "c"]);
		writeFileSync(join(nightDir, "state.json"), JSON.stringify({ jobs: JOBS, onlyJobId: "b" }));
		assert.deepEqual(workJobIds(nightDir), ["b"]);
		assert.deepEqual(workJobIds(join(runs, "no-such-night")), []);
	} finally {
		rmSync(runs, { recursive: true, force: true });
	}
});

test("round map: the map step runs the Jobs tool once per job with work, in order, and the round ends with the job count", async () => {
	const { runs, nightDir } = night();
	try {
		const { runner, calls } = roundRunner(nightDir, "start-1");
		const result = await runner.run(createMapRoundWorkflow(), { input: { target: "/tmp/t" } });
		assert.equal(result.status, "succeeded");
		assert.deepEqual(calls, ["scout", "lead", "job:a", "job:b", "job:c", "review", "audit-merges", "receipts", "approvals"]);
		assert.equal((result.output as { jobCount: number }).jobCount, 3);
		const saved = JSON.parse(readFileSync(join(nightDir, "checkpoint.json"), "utf8"));
		assert.equal(saved.checkpoint.phase, "finished");
		assert.ok(saved.checkpoint.completedNodeIds.includes("approvals"), "the saved checkpoint is the round's, not a child's");
		assert.equal(existsSync(join(nightDir, JOB_CHILDREN_DIR, "night9-round-1.json")), true);
	} finally {
		rmSync(runs, { recursive: true, force: true });
	}
});

test("round map: after a kill in the middle of the second job, the resume runs only the jobs that did not finish", async () => {
	const { runs, nightDir } = night();
	try {
		// The first start is a process of its own, and it is killed (SIGKILL) inside the Jobs tool of job b.
		const first = spawnSync(process.execPath, ["--test-name-pattern", "never", import.meta.filename], { env: { ...process.env, ROUND_MAP_KILL_DIR: nightDir }, encoding: "utf8" });
		assert.equal(first.signal, "SIGKILL");
		assert.equal(readFileSync(join(nightDir, "calls.log"), "utf8").trim(), "start-1 scout start-1 lead start-1 job:a start-1 job:b");
		const saved = JSON.parse(readFileSync(join(nightDir, "checkpoint.json"), "utf8"));
		assert.notEqual(saved.checkpoint.phase, "finished");
		assert.ok(saved.checkpoint.completedNodeIds.includes("queue") && !saved.checkpoint.completedNodeIds.includes("jobs"));
		// The second start resumes from the round's checkpoint, under a new journal epoch.
		const { runner, calls } = roundRunner(nightDir, "start-2");
		const result = await runner.resume(createMapRoundWorkflow(), { input: { target: "/tmp/t" } }, { checkpoint: saved.checkpoint, runId: saved.workflowRunId });
		assert.equal(result.status, "succeeded");
		assert.deepEqual(calls, ["job:b", "job:c", "review", "audit-merges", "receipts", "approvals"]);
		assert.equal((result.output as { jobCount: number }).jobCount, 3);
	} finally {
		rmSync(runs, { recursive: true, force: true });
	}
});

test("round map: the setting, the epoch of a start, and the child workflow's id", () => {
	const { runs, nightDir } = night();
	try {
		assert.equal(roundMapOn(undefined), true);
		assert.equal(roundMapOn("on"), true);
		assert.equal(roundMapOn(" OFF "), false);
		assert.equal(startEpoch(nightDir), "start-0");
		recordStart(nightDir, { at: "2026-12-22T04:00:00+05:30", ms: 1, pid: 1 });
		recordStart(nightDir, { at: "2026-12-22T05:00:00+05:30", ms: 2, pid: 2 });
		assert.equal(startEpoch(nightDir), "start-2");
		assert.equal(JOB_CHILD_WORKFLOW, "nighttrace-job-run");
	} finally {
		rmSync(runs, { recursive: true, force: true });
	}
});

// The first start of the kill test: this file run as a process of its own, with the night folder in ROUND_MAP_KILL_DIR.
if (process.env.ROUND_MAP_KILL_DIR) {
	const { runner } = roundRunner(process.env.ROUND_MAP_KILL_DIR, "start-1", "b");
	await runner.run(createMapRoundWorkflow(), { input: { target: "/tmp/t" } });
}