/**
 * The graph of one job's Omega workflow (run by src/job-workflow.ts).
 *
 *   input -> branch -> fix -> test -> guard -> push -> gate -> outcome -> merged
 *                                                                      -> waits
 *            every step, when it fails ------------------------------> stopped
 *
 *   - Three named ends. After the last step an Omega decision step routes on the job's state: merged, or waits
 *     (for SonarQube's gate or for a person). A step that fails leaves by an Omega error route to stopped.
 *     So how a job ended is a place in the graph, and the workflow run itself ends as succeeded in all three.
 *   - Retry. An error inside a push or gate step (the network, GitHub, SonarQube) is retried once by Omega's own
 *     retry policy, after NIGHT_STEP_RETRY_MS (5 seconds by default). A job that stops (given up, nothing to fix) is
 *     never retried: only a thrown error is.
 *   - Step times. Omega's step hooks measure every step, and the night log gets one line per job with the times.
 *   - Trace. The steps go to runs/<night>/job-trace.json through Omega's FileTraceSink.
 */
import { FileTraceSink, decisionStep, defineWorkflow, inputStep, outputStep, toolStep, workflowEdge } from "@future-agi/omega-core";

/** The steps Omega retries once after an error. They talk to GitHub and SonarQube, and running them again is safe. */
export const RETRY_STEPS = ["push", "gate"];

/** The trace of the job workflows in a night's folder. */
export const JOB_TRACE_FILE = "job-trace.json";

/** The named ends of the job graph. */
export const JOB_ENDS = ["merged", "waits", "stopped"] as const;
export type JobEnd = (typeof JOB_ENDS)[number];

/** How long Omega waits before it retries a step: NIGHT_STEP_RETRY_MS, 5000 by default, at most 30000. */
export function retryBackoffMs(setting: string | undefined = process.env.NIGHT_STEP_RETRY_MS): number {
	const ms = Number.parseInt(setting ?? "", 10);
	return Number.isInteger(ms) && ms >= 0 ? Math.min(ms, 30000) : 5000;
}

/**
 * Build the graph for the steps a job still has to do. Each step is the Omega tool job-<step>.
 * `again` is asked by Omega after a failed push or gate step and says whether to run it once more.
 */
export function jobGraph(steps: readonly string[], again: () => boolean, backoffMs: number) {
	const retry = { maxAttempts: 2, backoffMs, retryOn: again };
	const nodes = [
		inputStep(),
		...steps.map((step) => toolStep(step, `job-${step}`, RETRY_STEPS.includes(step) ? { retry } : {})),
		decisionStep("outcome"),
		...JOB_ENDS.map((end) => outputStep(end)),
	];
	const edges = [];
	let before = "input";
	for (const step of steps) {
		edges.push(workflowEdge(before, step), workflowEdge(step, "stopped", { kind: "error" }));
		before = step;
	}
	edges.push(
		workflowEdge(before, "outcome"),
		workflowEdge("outcome", "merged", { kind: "branch", condition: { path: "output.content.jobStatus", equals: "merged" } }),
		workflowEdge("outcome", "waits", { kind: "fallback" }),
	);
	return defineWorkflow({ id: "nighttrace-job", name: "Job", steps: nodes, edges }).workflow;
}

/** The named end a run reached: the last step of the run, when it is one of the three ends. */
export function endOf(stepIds: readonly string[]): JobEnd | undefined {
	const last = stepIds[stepIds.length - 1];
	return JOB_ENDS.find((end) => end === last);
}

/** Omega step hooks that measure every tool step, in milliseconds. A step that Omega ran twice counts both runs. */
export function stepTimer(now: () => number = Date.now) {
	const started = new Map<string, number>();
	const times: Record<string, number> = {};
	return {
		times,
		hooks: {
			beforeToolNode: (ctx: { node: { id: string } }): void => {
				started.set(ctx.node.id, now());
			},
			afterToolNode: (ctx: { node: { id: string } }): void => {
				times[ctx.node.id] = (times[ctx.node.id] ?? 0) + now() - (started.get(ctx.node.id) ?? now());
			},
		},
	};
}

/** The step times as text for the night log: "branch 1 s, fix 42 s". */
export function timesText(times: Record<string, number>): string {
	const parts = Object.entries(times).map(([step, ms]) => `${step} ${Math.round(ms / 1000)} s`);
	return parts.length > 0 ? parts.join(", ") : "no step ran";
}

/** Omega's file trace for the job workflows of a night. */
export function jobTrace(nightDir: string): FileTraceSink {
	return new FileTraceSink(`${nightDir}/${JOB_TRACE_FILE}`);
}
