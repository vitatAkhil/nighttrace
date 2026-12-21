/**
 * Checkpoint saver — onEvent handler following cookbook 39 pattern.
 * Writes runs/<night>/checkpoint.json via temp file then rename.
 */
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { JOB_CHILD_WORKFLOW } from "./round-map.js";

export function createCheckpointSaver(nightDir: string) {
	const checkpointPath = `${nightDir}/checkpoint.json`;

	return (event: any) => {
		if (event.kind !== "workflow.checkpointed") return;
		// A child of the round's map step has checkpoints of its own, which Omega keeps. checkpoint.json is the round's.
		if (event.workflowId === JOB_CHILD_WORKFLOW) return;
		mkdirSync(nightDir, { recursive: true });
		const tmp = `${checkpointPath}.tmp`;
		writeFileSync(tmp, JSON.stringify({
			workflowRunId: event.workflowRunId,
			checkpoint: event.checkpoint
		}));
		renameSync(tmp, checkpointPath);
	};
}
