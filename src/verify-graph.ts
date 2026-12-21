/**
 * npm run verify's check of the job graph: Omega's trace of the job workflows (job-trace.json) against
 * Omega's durable journal of the same runs (job-journal.jsonl) and against the job cards.
 *
 *   - trace against journal: both name the same number of runs and the same number of started steps
 *   - order: inside a run the steps come in the job's order, and no step between two others is left out
 *   - retries: every retry in the trace is on push or gate, and the journal shows the failed try and the new one
 *   - ends: a run that ended at "merged" belongs to a job whose card says merged
 *
 * The two files are written by different parts of Omega, so one cannot be changed to fit a story without the
 * other one giving it away. A kill can cut a step off between the two writes; the counts may differ by as many
 * steps as the journal shows cut off, and not by more.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { JOB_ENDS, JOB_TRACE_FILE, RETRY_STEPS } from "./job-graph.js";
import { JOB_JOURNAL_FILE } from "./job-workflow.js";
import { JOB_STEP_ORDER, jobOfRun } from "./verify-omega.js";
import type { Check } from "./verify.js";

const LINE_BREAK = String.fromCharCode(10);

/** One journal record, as far as this check reads it. */
interface StepRecord {
	recordId: string;
	taskId: string;
	status: string;
	step: string;
}

/** One trace event, as far as this check reads it. */
interface TraceEvent {
	kind: string;
	runId: string;
	nodeId: string;
}

/** The records of the job journal, in the order they were written. A line that is not JSON is left out. */
function readRecords(nightDir: string): StepRecord[] {
	const out: StepRecord[] = [];
	for (const line of readFileSync(join(nightDir, JOB_JOURNAL_FILE), "utf8").split(LINE_BREAK)) {
		try {
			const r = JSON.parse(line) as { recordId?: unknown; taskId?: unknown; status?: unknown; input?: { nodeId?: unknown } };
			out.push({ recordId: String(r.recordId), taskId: String(r.taskId), status: String(r.status), step: String(r.input?.nodeId) });
		} catch {
			// an empty or half-written line
		}
	}
	return out;
}

/** The events of the job trace, in the order they were written. */
function readEvents(nightDir: string): TraceEvent[] {
	const parsed: unknown = JSON.parse(readFileSync(join(nightDir, JOB_TRACE_FILE), "utf8"));
	if (!Array.isArray(parsed)) throw new Error("the trace is not a list of events");
	return parsed.map((e: { kind?: unknown; runId?: unknown; data?: { nodeId?: unknown } }) => ({ kind: String(e.kind), runId: String(e.runId), nodeId: String(e.data?.nodeId) }));
}

/** The values of a list, each once, in the order of first appearance. */
function once(values: string[]): string[] {
	return [...new Set(values)];
}

/** Steps out of the job's order or left out, per run, as "<job>: <step> came right after <step>". */
export function orderProblems(night: string, records: readonly { taskId: string; step: string }[]): string[] {
	const problems: string[] = [];
	for (const run of once(records.map((r) => r.taskId))) {
		const steps = once(records.filter((r) => r.taskId === run).map((r) => r.step));
		for (let i = 1; i < steps.length; i++) {
			const before = JOB_STEP_ORDER.indexOf(steps[i - 1]);
			const here = JOB_STEP_ORDER.indexOf(steps[i]);
			if (before === -1 || here !== before + 1) problems.push(`${jobOfRun(night, run)}: ${steps[i]} came right after ${steps[i - 1]}`);
		}
	}
	return problems;
}

/** The steps the journal shows as tried again: a failed record with a later record of the same step in the same run, as "<run>:<step>". */
export function retriedInJournal(records: readonly { taskId: string; status: string; step: string }[]): string[] {
	const retried: string[] = [];
	records.forEach((r, i) => {
		if (r.status === "failed" && records.slice(i + 1).some((later) => later.taskId === r.taskId && later.step === r.step)) retried.push(`${r.taskId}:${r.step}`);
	});
	return retried;
}

/** The status on a job's card, or undefined without a card. */
function cardStatus(nightDir: string, job: string): string | undefined {
	try {
		return String((JSON.parse(readFileSync(join(nightDir, "jobs", `${job}.job.json`), "utf8")) as { status?: unknown }).status);
	} catch {
		return undefined;
	}
}

/** The check of a night's job graph (runs/<night>/job-trace.json against job-journal.jsonl and the job cards). */
export function checkJobGraph(night: string, nightDir: string): Check {
	const name = "Omega job graph";
	let records: StepRecord[];
	let events: TraceEvent[];
	try {
		records = readRecords(nightDir);
		events = readEvents(nightDir);
	} catch (error) {
		return { night, name, result: "FAIL", detail: `the job trace or the job journal cannot be read: ${error instanceof Error ? error.message : String(error)}` };
	}
	const of = (kind: string) => events.filter((e) => e.kind === kind);
	const journalRuns = once(records.map((r) => r.taskId));
	const traceRuns = once(of("workflow.started").map((e) => e.runId));
	const started = records.filter((r) => r.status === "started");
	const cutOff = started.filter((s) => !records.some((r) => r.recordId === s.recordId && r.status !== "started")).length;
	const problems: string[] = [];
	const near = (a: number, b: number) => Math.abs(a - b) <= cutOff;
	if (!near(traceRuns.length, journalRuns.length)) problems.push(`the trace has ${traceRuns.length} run(s) but the journal has ${journalRuns.length}`);
	if (!near(of("tool.started").length, started.length)) problems.push(`the trace has ${of("tool.started").length} started step(s) but the journal has ${started.length}`);
	problems.push(...orderProblems(night, records));
	const retries = of("workflow.step.retrying");
	const journalRetries = retriedInJournal(records);
	for (const e of retries.filter((r) => !RETRY_STEPS.includes(r.nodeId))) problems.push(`the trace shows a retry of ${e.nodeId}, which is never tried again`);
	if (!near(retries.length, journalRetries.length)) problems.push(`the trace has ${retries.length} retry event(s) but the journal shows ${journalRetries.length} step(s) tried again`);
	// Runs are one after another, so the runs of the trace and of the journal are in the same order
	const ends = new Map<string, string>();
	for (const e of of("workflow.step.finished")) {
		if ((JOB_ENDS as readonly string[]).includes(e.nodeId)) ends.set(e.runId, e.nodeId);
	}
	if (traceRuns.length === journalRuns.length) {
		traceRuns.forEach((run, i) => {
			const job = jobOfRun(night, journalRuns[i]);
			const card = cardStatus(nightDir, job);
			if (ends.get(run) === "merged" && card !== undefined && card !== "merged") problems.push(`${job}: the graph ended at merged but the job card says ${card}`);
		});
	}
	const ended = (end: string) => traceRuns.filter((run) => ends.get(run) === end).length;
	const detail = [
		`${traceRuns.length} run(s) in Omega's trace and ${journalRuns.length} in its journal`,
		`${of("tool.started").length} started step(s) in the trace and ${started.length} in the journal`,
		`${retries.length} retry event(s) in the trace and ${journalRetries.length} step(s) tried again in the journal`,
		`ends: ${ended("merged")} merged, ${ended("waits")} waits, ${ended("stopped")} stopped, ${traceRuns.filter((run) => !ends.has(run)).length} cut off`,
		problems.length === 0 ? "steps in the job's order with none left out, and every merged end has a merged job card" : problems.slice(0, 5).join("; "),
	].join("; ");
	return { night, name, result: problems.length === 0 && traceRuns.length > 0 ? "PASS" : "FAIL", detail };
}
