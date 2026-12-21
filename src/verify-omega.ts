/**
 * Two checks of npm run verify on what a night left behind of its Omega use.
 *
 *   - missingJobSteps: the night's state says which step each job reached. Every step up to that one must have a
 *     record in the job journal (finished, or cut off by a kill). A step that was done but left no record fails
 *     the check, so a job step can never go missing from the journal without anyone seeing it.
 *   - checkPauses: every approval's last Omega answer must fit its state (waiting, succeeded for approved, refused
 *     for declined), and the checkpoint that the answer resumes must be there, be a waiting run, and be the run
 *     the approval names.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readPauses } from "./pauses.js";
import type { Check } from "./verify.js";

/** The steps of a job, in order (the same list as JOB_STEPS in src/agents/jobs.ts). */
export const JOB_STEP_ORDER = ["branch", "fix", "test", "guard", "push", "gate"];

/** What Omega must have answered last for each state of an approval. */
const LAST_ANSWER: Record<string, string> = { waiting: "waiting", approved: "succeeded", declined: "refused" };

/** The job in the id of a job workflow run: <night>-job-<job>-<time>. */
export function jobOfRun(night: string, taskId: string): string {
	const head = `${night}-job-`;
	const rest = taskId.startsWith(head) ? taskId.slice(head.length) : taskId;
	const cut = rest.lastIndexOf("-");
	return cut > 0 ? rest.slice(0, cut) : rest;
}

/** The job steps that the night's state says are done but that have no record in the job journal, as job:step. */
export function missingJobSteps(night: string, nightDir: string, records: readonly { taskId: string; input?: unknown }[]): string[] {
	let jobs: Record<string, { lastStep?: string } | undefined> = {};
	try {
		jobs = (JSON.parse(readFileSync(join(nightDir, "state.json"), "utf8")) as { jobs?: typeof jobs }).jobs ?? {};
	} catch {
		return [];
	}
	const recorded = new Set(records.map((r) => `${jobOfRun(night, r.taskId)}:${String((r.input as { nodeId?: unknown } | undefined)?.nodeId)}`));
	const missing: string[] = [];
	for (const [id, job] of Object.entries(jobs)) {
		const done = JOB_STEP_ORDER.slice(0, JOB_STEP_ORDER.indexOf(job?.lastStep ?? "") + 1);
		for (const step of done) {
			if (!recorded.has(`${id}:${step}`)) missing.push(`${id}:${step}`);
		}
	}
	return missing;
}

/** What is wrong with one approval's Omega record, or undefined. */
function approvalProblem(nightDir: string, pause: { id: string; status: string; omega: string[]; checkpoint?: string; omegaRun?: string }): string | undefined {
	const last = pause.omega[pause.omega.length - 1];
	if (last !== LAST_ANSWER[pause.status]) return `${pause.id} is ${pause.status} but Omega's last answer is ${last}`;
	if (!pause.checkpoint) return undefined;
	try {
		const saved = JSON.parse(readFileSync(join(nightDir, pause.checkpoint), "utf8"));
		const fits = saved.checkpoint?.phase === "waiting" && saved.workflowRunId === pause.omegaRun;
		return fits ? undefined : `${pause.id}: ${pause.checkpoint} is not the waiting Omega run of this approval`;
	} catch {
		return `${pause.id}: the Omega checkpoint ${pause.checkpoint} cannot be read`;
	}
}

/** The check of a night's pauses (runs/<night>/pauses.json). */
export function checkPauses(night: string, nightDir: string): Check {
	const pauses = readPauses(nightDir);
	const approvals = pauses.filter((p) => p.kind === "approval");
	const count = (status: string) => approvals.filter((p) => p.status === status).length;
	const wrong = approvals.map((p) => approvalProblem(nightDir, p)).filter((problem): problem is string => problem !== undefined);
	const detail = [
		`${approvals.length} approval(s): ${count("waiting")} waiting, ${count("approved")} approved, ${count("declined")} declined`,
		`${approvals.filter((p) => p.checkpoint).length} with the Omega checkpoint that the answer resumes, ${approvals.filter((p) => p.resumed).length} answered by resuming it`,
		`${pauses.length - approvals.length} wait(s) between rounds`,
		...wrong.slice(0, 5),
	].join("; ");
	return { night, name: "Omega pauses", result: wrong.length === 0 ? "PASS" : "FAIL", detail };
}
