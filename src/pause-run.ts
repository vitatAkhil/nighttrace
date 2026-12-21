/**
 * One pause as an Omega workflow run, and the checkpoint that makes a waiting approval durable.
 *
 * An approval that waits is an Omega run that ended as waiting. Omega hands out a checkpoint of that run.
 * NightTrace keeps it in runs/<night>/pause-checkpoints/<job>.json. When a person has decided, the answer
 * resumes that same run from the checkpoint: in a later round, in a later night, or after the process was killed.
 * Omega's journal records tool steps only, and a wait or approval step is not one, so the checkpoint is what
 * carries the waiting run across a stop of the process.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AgentWorkflowRunner, InMemoryTraceSink, OmegaRuntime, ProviderRegistry, ToolRegistry, approvalStep, defineWorkflow, inputStep, outputStep, waitStep } from "@future-agi/omega-core";

/** The folder of the approval checkpoints in a night's folder. */
export const PAUSE_CHECKPOINTS_DIR = "pause-checkpoints";

/** A waiting Omega run: its id and its checkpoint, as Omega's workflow.checkpointed event gives them. */
export interface SavedRun {
	workflowRunId: string;
	checkpoint: unknown;
}

/** The workflow of one pause: input, a wait step or an approval step, output. */
export function pauseWorkflow(kind: "wait" | "approval", reason: string, expiresAfterMs?: number) {
	const expiry = expiresAfterMs === undefined ? {} : { expiresAfterMs };
	const pause = kind === "wait" ? waitStep("pause", { reason }) : approvalStep("pause", { reason, ...expiry });
	return defineWorkflow({
		id: `nighttrace-${kind}`,
		name: kind === "wait" ? "Wait for the next round" : "Wait for a person",
		steps: [inputStep(), pause, outputStep("final", { inputFrom: "nodes.pause.content" })],
	}).workflow;
}

/** A runner for one pause. held.run gets the run's latest checkpoint. */
export function pauseRunner(held: { run?: SavedRun } = {}) {
	return new AgentWorkflowRunner({
		runtime: new OmegaRuntime({ tools: new ToolRegistry(), providers: new ProviderRegistry(), trace: new InMemoryTraceSink() }),
		onEvent: (event: { kind: string; workflowRunId?: string; checkpoint?: unknown }) => {
			if (event.kind === "workflow.checkpointed" && event.workflowRunId) held.run = { workflowRunId: event.workflowRunId, checkpoint: event.checkpoint };
		},
	});
}

/** Keep the checkpoint of a waiting approval in the night's folder. Gives the file's path inside that folder. */
export function keepCheckpoint(nightDir: string, id: string, saved: SavedRun): string {
	const file = `${PAUSE_CHECKPOINTS_DIR}/${encodeURIComponent(id)}.json`;
	mkdirSync(join(nightDir, PAUSE_CHECKPOINTS_DIR), { recursive: true });
	writeFileSync(join(nightDir, file), JSON.stringify(saved, null, 2));
	return file;
}

/**
 * Answer a waiting approval by resuming its own Omega run from the kept checkpoint.
 * Gives Omega's status (succeeded for approved, refused for declined), or undefined when that run cannot be resumed.
 */
export async function resumeApproval(nightDir: string, pause: { checkpoint?: string; reason: string; expiresMs?: number }, approved: boolean): Promise<string | undefined> {
	if (!pause.checkpoint) return undefined;
	try {
		const saved = JSON.parse(readFileSync(join(nightDir, pause.checkpoint), "utf8"));
		const options = { input: { reason: pause.reason }, metadata: { workflowApprovals: { pause: { approved } } } };
		const result = await pauseRunner().resume(pauseWorkflow("approval", pause.reason, pause.expiresMs), options, { checkpoint: saved.checkpoint, runId: saved.workflowRunId });
		return result.status === "succeeded" || result.status === "refused" ? result.status : undefined;
	} catch {
		return undefined;
	}
}
