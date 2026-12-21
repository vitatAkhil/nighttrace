/**
 * verify's check of the job graph (src/verify-graph.ts): Omega's trace against Omega's journal and the job cards.
 *   - a night with a retry, a merged job and a stopped job passes, also after a kill in the middle of a step
 *   - a step taken out of the journal, a retry taken out of the trace, a run taken out of the trace and a
 *     merged end without a merged job card each fail the check
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { runJobWorkflow, JOB_JOURNAL_FILE } = await import("../dist/job-workflow.js");
const { JOB_TRACE_FILE } = await import("../dist/job-graph.js");
const { checkJobGraph, orderProblems, retriedInJournal } = await import("../dist/verify-graph.js");
const { verifyNight } = await import("../dist/verify.js");

const STEPS = ["branch", "fix", "test", "guard", "push", "gate"];
const LOG_DIR = mkdtempSync(join(tmpdir(), "nighttrace-graph-log-"));
process.env.NIGHTTRACE_RUNS_DIR = LOG_DIR;

/** A night with two jobs: sonar-1 is merged after one retry of push, pkg-a stops at fix. */
async function night() {
	const runs = mkdtempSync(join(tmpdir(), "nighttrace-graph-"));
	const nightDir = join(runs, "night9");
	mkdirSync(join(nightDir, "jobs"), { recursive: true });
	let pushes = 0;
	const flaky = async (step: string) => {
		if (step === "push" && pushes++ === 0) throw new Error("network");
		return true;
	};
	await runJobWorkflow({ nightDir, jobId: "sonar-1", steps: STEPS, runStep: flaky, retryMs: 1, jobStatus: () => "merged" });
	await runJobWorkflow({ nightDir, jobId: "pkg-a", steps: ["branch", "fix"], runStep: async (step: string) => step !== "fix", jobStatus: () => "gave-up" });
	writeFileSync(join(nightDir, "jobs", "sonar-1.job.json"), JSON.stringify({ id: "sonar-1", status: "merged" }));
	writeFileSync(join(nightDir, "jobs", "pkg-a.job.json"), JSON.stringify({ id: "pkg-a", status: "gave-up" }));
	const journal = join(nightDir, JOB_JOURNAL_FILE);
	const trace = join(nightDir, JOB_TRACE_FILE);
	return { runs, nightDir, journal, trace, journalText: readFileSync(journal, "utf8"), events: JSON.parse(readFileSync(trace, "utf8")) as { kind: string; runId: string; data: { nodeId?: string } }[] };
}

test("verify: the job graph check passes when Omega's trace, its journal and the job cards tell the same story", async () => {
	const { runs, nightDir } = await night();
	try {
		const check = checkJobGraph("night9", nightDir);
		assert.equal(check.result, "PASS");
		assert.equal(check.detail, "2 run(s) in Omega's trace and 2 in its journal; 9 started step(s) in the trace and 9 in the journal; 1 retry event(s) in the trace and 1 step(s) tried again in the journal; ends: 1 merged, 0 waits, 1 stopped, 0 cut off; steps in the job's order with none left out, and every merged end has a merged job card");
		const names = (await verifyNight(runs, "night9")).map((c: { name: string; result: string }) => `${c.name}: ${c.result}`);
		assert.ok(names.includes("Omega job graph: PASS"), names.join(", "));
	} finally {
		rmSync(runs, { recursive: true, force: true });
	}
});

test("verify: a step taken out of the journal, a retry or a run taken out of the trace, and a merged end without a merged card each fail", async () => {
	const { runs, nightDir, journal, trace, journalText, events } = await night();
	try {
		// the fix step of sonar-1 disappears from the journal
		const lines = journalText.split(String.fromCharCode(10));
		writeFileSync(journal, lines.filter((l) => !(l.includes("job-sonar-1-") && l.includes('"nodeId":"fix"'))).join(String.fromCharCode(10)));
		const gap = checkJobGraph("night9", nightDir);
		assert.equal(gap.result, "FAIL");
		assert.match(gap.detail, /the trace has 9 started step[(]s[)] but the journal has 8; sonar-1: test came right after branch$/);
		writeFileSync(journal, journalText);

		// the retry disappears from the trace
		writeFileSync(trace, JSON.stringify(events.filter((e) => e.kind !== "workflow.step.retrying")));
		assert.match(checkJobGraph("night9", nightDir).detail, /the trace has 0 retry event[(]s[)] but the journal shows 1 step[(]s[)] tried again$/);

		// a retry of a step that is never tried again
		writeFileSync(trace, JSON.stringify(events.map((e) => (e.kind === "workflow.step.retrying" ? { ...e, data: { nodeId: "fix" } } : e))));
		assert.match(checkJobGraph("night9", nightDir).detail, /the trace shows a retry of fix, which is never tried again$/);

		// a whole run disappears from the trace
		const second = events.filter((e) => e.kind === "workflow.started")[1].runId;
		writeFileSync(trace, JSON.stringify(events.filter((e) => e.runId !== second)));
		assert.match(checkJobGraph("night9", nightDir).detail, /the trace has 1 run[(]s[)] but the journal has 2; the trace has 7 started step[(]s[)] but the journal has 9$/);
		writeFileSync(trace, JSON.stringify(events));

		// the graph says merged, the job card does not
		writeFileSync(join(nightDir, "jobs", "sonar-1.job.json"), JSON.stringify({ id: "sonar-1", status: "ready-for-review" }));
		const end = checkJobGraph("night9", nightDir);
		assert.equal(end.result, "FAIL");
		assert.match(end.detail, /sonar-1: the graph ended at merged but the job card says ready-for-review$/);

		// files that cannot be read
		writeFileSync(trace, "{ not a list");
		assert.match(checkJobGraph("night9", nightDir).detail, /^the job trace or the job journal cannot be read: /);
		writeFileSync(trace, JSON.stringify({ events: [] }));
		assert.match(checkJobGraph("night9", nightDir).detail, /the trace is not a list of events$/);
	} finally {
		rmSync(runs, { recursive: true, force: true });
	}
});

test("verify: a job killed in the middle of a step still passes, and the detail counts the run as cut off", async () => {
	const runs = mkdtempSync(join(tmpdir(), "nighttrace-graph-kill-"));
	const nightDir = join(runs, "night9");
	mkdirSync(nightDir, { recursive: true });
	try {
		const killed = spawnSync(process.execPath, ["--test-name-pattern", "never", import.meta.filename], { env: { ...process.env, GRAPH_KILL_DIR: nightDir }, encoding: "utf8" });
		assert.equal(killed.signal, "SIGKILL");
		await runJobWorkflow({ nightDir, jobId: "sonar-1", steps: ["test", "guard", "push", "gate"], runStep: async () => true, jobStatus: () => "ready-for-review" });
		const check = checkJobGraph("night9", nightDir);
		assert.equal(check.result, "PASS", check.detail);
		assert.match(check.detail, /^2 run[(]s[)] in Omega's trace and 2 in its journal; 7 started step[(]s[)] in the trace and 7 in the journal; .*ends: 0 merged, 1 waits, 0 stopped, 1 cut off; /);
	} finally {
		rmSync(runs, { recursive: true, force: true });
	}
});

test("verify: the order of steps and the retries are read from the journal alone", () => {
	const rec = (taskId: string, step: string, status = "succeeded") => ({ taskId, step, status });
	assert.deepEqual(orderProblems("night9", [rec("night9-job-a-1", "test"), rec("night9-job-a-1", "guard"), rec("night9-job-a-1", "push")]), []);
	assert.deepEqual(orderProblems("night9", [rec("night9-job-a-1", "fix"), rec("night9-job-a-1", "branch")]), ["a: branch came right after fix"]);
	assert.deepEqual(orderProblems("night9", [rec("night9-job-a-1", "deploy"), rec("night9-job-a-1", "branch")]), ["a: branch came right after deploy"]);
	assert.deepEqual(retriedInJournal([rec("r1", "push", "failed"), rec("r1", "push"), rec("r2", "test", "failed"), rec("r2", "gate", "failed"), rec("r3", "gate")]), ["r1:push"]);
});

// The killed start of the kill test: this file run as a process of its own, killed inside the test step.
if (process.env.GRAPH_KILL_DIR) {
	const dying = async (step: string) => {
		if (step === "test") process.kill(process.pid, "SIGKILL");
		return true;
	};
	await runJobWorkflow({ nightDir: process.env.GRAPH_KILL_DIR, jobId: "sonar-1", steps: STEPS, runStep: dying });
}
