/**
 * One Omega workflow per job: each step of a job (branch, fix, test, guard, push, gate) runs as a step of its own
 * Omega workflow, so Omega's durable journal holds one record per job step, not one for the whole Jobs tool.
 *
 * The Jobs tool hands over the steps a job still has to do and one function that runs a step (src/agents/jobs.ts).
 * This file builds the workflow, registers one Omega tool per step, and runs it with Omega's AgentWorkflowRunner and a
 * FileOmegaDurableTaskJournalStore on runs/<night>/job-journal.jsonl. What the journal then shows for a job:
 *   - every finished step as succeeded
 *   - the step where the job stopped (given up, or nothing to fix) as failed, and no record for the steps after it
 * What it does not change: the step's own code, its saved state and the way a killed job goes on. A start after a kill
 * hands over only the steps that are left, and they run as a new workflow run with its own id.
 *
 * The job never depends on the workflow:
 *   - an error inside a step comes out again as the same error
 *   - when Omega ends early although the job did not stop, the steps that did not run are run directly, and the
 *     night log says so
 *   - NIGHT_JOB_WORKFLOW=off runs the steps directly, as before this file
 */
import { basename } from "node:path";
import { AgentWorkflowRunner, FileOmegaDurableTaskJournalStore, OmegaRuntime, ProviderRegistry, ToolRegistry, tool } from "@future-agi/omega-core";
import { RETRY_STEPS, endOf, jobGraph, jobTrace, retryBackoffMs, stepTimer, timesText, type JobEnd } from "./job-graph.js";
import { appendLog } from "./log.js";

/** The journal of the job workflows in a night's folder. */
export const JOB_JOURNAL_FILE = "job-journal.jsonl";

/** How the steps of one job were run. */
export interface JobWorkflowResult {
	/** The steps that were started, in order. */
	ran: string[];
	/** The step where the job stopped, when it stopped. */
	stoppedAt?: string;
	/** succeeded or failed: Omega's status of the workflow run. off: the setting is off. direct: steps were run without Omega. */
	omega: string;
	/** The id of the workflow run in the journal. */
	runId?: string;
	/** The named end the job graph reached: merged, waits or stopped (src/job-graph.ts). */
	end?: JobEnd;
	/** Milliseconds per step, measured by Omega's step hooks. */
	times?: Record<string, number>;
}

export interface JobWorkflowInput {
	nightDir: string;
	jobId: string;
	/** The steps the job still has to do, in order. */
	steps: readonly string[];
	/** Runs one step. Gives false when the job stops at this step. */
	runStep: (step: string) => Promise<boolean>;
	setting?: string;
	now?: () => number;
	/** The job's state after its last step, for the decision step: merged goes to the merged end. */
	jobStatus?: () => string;
	/** How long Omega waits before it retries a push or gate step. */
	retryMs?: number;
}

/** Thrown inside a step's tool when the job stops there, so Omega records the step as failed and runs no later step. */
class JobStopped extends Error {}

/** On unless NIGHT_JOB_WORKFLOW is off. */
export function jobWorkflowOn(setting: string | undefined = process.env.NIGHT_JOB_WORKFLOW): boolean {
	return setting !== "off";
}

/** The id of one workflow run: the night, the job and the time, so a start after a kill gets a new one. */
export function jobRunId(nightDir: string, jobId: string, now: number): string {
	return `${basename(nightDir)}-job-${jobId}-${now}`;
}

/** Run the steps of one job as an Omega workflow. */
export async function runJobWorkflow(input: JobWorkflowInput): Promise<JobWorkflowResult> {
	const state = { ran: [] as string[], stoppedAt: undefined as string | undefined, failed: false, error: undefined as unknown, retry: false, retried: [] as string[] };
	const once = async (step: string): Promise<boolean> => {
		if (!state.ran.includes(step)) state.ran.push(step);
		const goOn = await input.runStep(step);
		if (!goOn) state.stoppedAt = step;
		return goOn;
	};
	const direct = async (): Promise<void> => {
		for (const step of input.steps) {
			if (state.ran.includes(step)) continue;
			if (!(await once(step))) break;
		}
	};
	if (input.steps.length === 0 || !jobWorkflowOn(input.setting)) {
		await direct();
		return { ran: state.ran, stoppedAt: state.stoppedAt, omega: "off" };
	}

	const tools = new ToolRegistry();
	for (const step of input.steps) {
		tools.register(tool({
			name: `job-${step}`,
			description: `The ${step} step of one job.`,
			inputSchema: {},
			execute: async () => {
				let goOn = false;
				try {
					goOn = await once(step);
				} catch (error) {
					// The first error of a push or gate step goes to Omega, which runs the step once more (src/job-graph.ts)
					if (RETRY_STEPS.includes(step) && !state.retried.includes(step)) {
						state.retried.push(step);
						state.retry = true;
						throw error;
					}
					state.failed = true;
					state.error = error;
					state.stoppedAt = step;
				}
				if (!goOn) throw new JobStopped(`the job stopped at step ${step}`);
				return { status: "done", step, jobStatus: input.jobStatus?.() ?? "" };
			},
		}));
	}
	// Omega asks this after a failed push or gate step: true once, for the error the step's tool handed on
	const again = (): boolean => {
		const wanted = state.retry;
		state.retry = false;
		return wanted;
	};
	const workflow = jobGraph(input.steps, again, input.retryMs ?? retryBackoffMs());
	const timer = stepTimer();
	const runId = jobRunId(input.nightDir, input.jobId, (input.now ?? Date.now)());
	const runner = new AgentWorkflowRunner({
		runtime: new OmegaRuntime({ tools, providers: new ProviderRegistry(), trace: jobTrace(input.nightDir) }),
		journal: { store: new FileOmegaDurableTaskJournalStore(`${input.nightDir}/${JOB_JOURNAL_FILE}`), runId },
		stepHooks: timer.hooks,
	});
	let omega = "failed";
	let end: JobEnd | undefined;
	try {
		const result = await runner.run(workflow, { input: { jobId: input.jobId } });
		omega = result.status;
		end = endOf(result.steps.map((s) => s.nodeId));
	} catch (error) {
		await appendLog("Jobs", `${input.jobId}: Omega's job workflow ended with an error (${error instanceof Error ? error.message : String(error)})`);
	}
	if (state.failed) throw state.error;
	if (state.stoppedAt === undefined && state.ran.length < input.steps.length) {
		await appendLog("Jobs", `${input.jobId}: Omega's job workflow ended early (${omega}), so the steps that did not run are run directly`);
		await direct();
		omega = "direct";
	}
	if (end) await appendLog("Jobs", `${input.jobId}: Omega job graph ended at ${end}; step times: ${timesText(timer.times)}`);
	return { ran: state.ran, stoppedAt: state.stoppedAt, omega, runId, end, times: timer.times };
}