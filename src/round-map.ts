/**
 * The jobs of a round as children of the round's Omega workflow.
 *
 *   input -> scout -> lead -> queue -> jobs (Omega mapStep: one child workflow per job) -> review -> receipts -> approvals
 *
 *   - queue is a small tool: the jobs of the night that still have work, as a list.
 *   - jobs is an Omega mapStep over that list. Each item runs the child workflow nighttrace-job-run, whose one step is
 *     the Jobs tool for that one job. One child at a time, in the Lead's order.
 *   - Omega keeps a checkpoint for every child (FileWorkflowChildCheckpointStore, in runs/<night>/job-children/).
 *     After a kill, runner.resume() goes on from the round's checkpoint and runs only the children that did not
 *     finish. The Jobs tool then takes the unfinished job up at its saved step, as before.
 *   - Each start of the night process writes its journal records under its own epoch (start-1, start-2, ...). Omega
 *     refuses to run a step again whose record says started, because it cannot know how far the step got. NightTrace
 *     does know: every job saves its step in state.json. So the new start gets a new epoch and the Jobs tool goes on
 *     from the saved step.
 *   - If Omega cannot resume the round, the round runs once more the old way (one jobs step), and the night log says so.
 *
 * NIGHT_JOBS_MAP=off keeps the old round: one jobs step that loops over the jobs in code.
 */
import { mkdirSync } from "node:fs";
import { FileOmegaDurableTaskJournalStore, FileWorkflowChildCheckpointStore, defineWorkflow, inputStep, mapStep, outputStep, tool, toolStep } from "@future-agi/omega-core";
import { readStarts } from "./starts.js";
import { readState } from "./state.js";

/** The id of the child workflow that runs one job. The checkpoint saver leaves its checkpoints out. */
export const JOB_CHILD_WORKFLOW = "nighttrace-job-run";

/** The folder of the child checkpoints in a night's folder. */
export const JOB_CHILDREN_DIR = "job-children";

/** True unless NIGHT_JOBS_MAP is off. */
export function roundMapOn(setting: string | undefined = process.env.NIGHT_JOBS_MAP): boolean {
	return (setting ?? "on").trim().toLowerCase() !== "off";
}

/** The journal epoch of this start of the night process: start-<number of starts so far>. */
export function startEpoch(nightDir: string): string {
	return `start-${readStarts(nightDir).length}`;
}

/** The ids of the jobs that still have work (no status, queued or in-progress), in the saved order. */
export function workJobIds(nightDir: string): string[] {
	const state = readState<{ jobs?: Record<string, { status?: string }>; onlyJobId?: string }>(`${nightDir}/state.json`);
	const jobs = state?.jobs ?? {};
	const only = state?.onlyJobId;
	return Object.keys(jobs)
		.filter((id) => !only || id === only)
		.filter((id) => !jobs[id]?.status || jobs[id].status === "queued" || jobs[id].status === "in-progress");
}

/** The queue tool: the list the map step runs, one item per job with work. jobCount is what the round ends with. */
export function createQueueTool(nightDir: string) {
	return tool({
		name: "queue",
		description: "List the jobs of the night that still have work, for the round's map step.",
		inputSchema: {},
		execute: async () => {
			const ids = workJobIds(nightDir);
			return { status: "ok", jobCount: ids.length, jobs: ids.map((id) => ({ mapJobId: id })) };
		},
	});
}

/** The child workflow of one job: the Jobs tool, which gets the item ({ mapJobId }) as its input. */
export function jobChildWorkflow() {
	return defineWorkflow({
		id: JOB_CHILD_WORKFLOW,
		name: "Job of a round",
		steps: [inputStep(), toolStep("job", "jobs"), outputStep("final", { inputFrom: "nodes.job.content" })],
	});
}

/** The round with the jobs as children of a map step. */
export function createMapRoundWorkflow() {
	return defineWorkflow({
		id: "nighttrace-round",
		name: "Round",
		steps: [
			inputStep(),
			toolStep("scout", "scout"),
			toolStep("lead", "lead"),
			toolStep("queue", "queue"),
			mapStep("jobs", jobChildWorkflow(), { inputFrom: "nodes.queue.content.jobs", maxConcurrency: 1 }),
			toolStep("review", "review"), toolStep("audit", "audit-merges"),
			toolStep("receipts", "receipts"),
			toolStep("approvals", "approvals"),
			outputStep("final", { inputFrom: "nodes.queue.content" }),
		],
	}).workflow;
}

/**
 * The runner options of a round with the map step: the journal under this start's epoch, a child checkpoint store
 * for this round, and checkpoints written before the next step starts.
 */
export function mapRunnerOptions(nightDir: string, runId: string, epochId: string = startEpoch(nightDir)) {
	mkdirSync(`${nightDir}/${JOB_CHILDREN_DIR}`, { recursive: true });
	return {
		journal: { store: new FileOmegaDurableTaskJournalStore(`${nightDir}/journal.jsonl`), runId, epochId },
		childCheckpoints: new FileWorkflowChildCheckpointStore(`${nightDir}/${JOB_CHILDREN_DIR}/${runId}.json`),
		durability: "sync" as const,
	};
}
