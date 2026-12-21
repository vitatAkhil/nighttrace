/**
 * The two places where NightTrace stops and waits, as Omega steps.
 *
 *   - Between two rounds the night waits (30 minutes by default). That pause is an Omega wait step: the run ends as
 *     waiting with the reason, and after the time has passed it is resumed with a resume value and ends as succeeded.
 *     Omega has no clock of its own here: NightTrace sleeps, Omega holds the pause and its reason.
 *   - A pull request that NightTrace may not merge waits for a person. That is an Omega approval step: the run ends
 *     as waiting with the reason. NightTrace never answers it itself. When a person merged the pull request the
 *     approval is answered as approved (Omega: succeeded), when a person closed it as declined (Omega: refused).
 *     Omega also keeps when the approval expires (3 days by default, NIGHT_APPROVAL_DAYS). An approval that still
 *     waits after that time is named once in the night log as overdue. It keeps waiting: only a person answers it.
 *     The waiting run's Omega checkpoint is kept in runs/<night>/pause-checkpoints/ (src/pause-run.ts). The answer
 *     resumes that same run from the checkpoint, also in a later night and after the process was stopped.
 *
 * Every pause is kept in runs/<night>/pauses.json with what Omega answered. A pause never stops the night: when
 * Omega cannot run the step, the night still sleeps and the pull request still waits, and the record says so.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tool } from "@future-agi/omega-core";
import { appendLog } from "./log.js";
import { keepCheckpoint, pauseRunner, pauseWorkflow, resumeApproval, type SavedRun } from "./pause-run.js";

/** The pauses of a night. */
export const PAUSES_FILE = "pauses.json";

export interface Pause {
	kind: "wait" | "approval";
	/** The round of a wait, or the job of an approval. */
	id: string;
	reason: string;
	/** waiting, then resumed for a wait, and approved or declined for an approval. A wait that a stop of the process cut off is interrupted. */
	status: "waiting" | "resumed" | "approved" | "declined" | "interrupted";
	/** What Omega answered, in order: waiting first, then succeeded or refused. */
	omega: string[];
	at: string;
	pullRequest?: number;
	/** The repository of an approval, so a job id of another repository is never answered. */
	repo?: string;
	/** When Omega says a waiting approval expires. */
	expiresAt?: string;
	/** True once the night log has said that the approval waits longer than that. */
	overdue?: boolean;
	/** The file of the waiting approval's Omega checkpoint, inside the night's folder. The answer resumes that run. */
	checkpoint?: string;
	/** The id of the approval's Omega workflow run. */
	omegaRun?: string;
	/** How long Omega lets the approval wait, in ms. Kept so that the answer builds the same workflow. */
	expiresMs?: number;
	/** True when the answer resumed the waiting Omega run; false when a new run took the answer. */
	resumed?: boolean;
}

/** The pauses kept for a night. */
export function readPauses(nightDir: string): Pause[] {
	try {
		return JSON.parse(readFileSync(join(nightDir, PAUSES_FILE), "utf8")) as Pause[];
	} catch {
		return [];
	}
}

function savePauses(nightDir: string, pauses: Pause[]): void {
	mkdirSync(nightDir, { recursive: true });
	writeFileSync(join(nightDir, PAUSES_FILE), JSON.stringify(pauses, null, 2));
}

/**
 * Run one pause as an Omega workflow: input, a wait step or an approval step, output.
 * Without an answer the run ends as waiting. With an answer it ends as succeeded, or as refused for a declined approval.
 */
export async function omegaPause(kind: "wait" | "approval", reason: string, answer?: { waitedMs: number } | { approved: boolean }): Promise<string> {
	return (await runPause(kind, reason, answer)).status;
}

/** How long an approval may wait before it is overdue: NIGHT_APPROVAL_DAYS, 3 days by default. */
export function approvalMs(setting: string | undefined = process.env.NIGHT_APPROVAL_DAYS): number {
	const days = Number.parseFloat(setting ?? "");
	return (Number.isFinite(days) && days > 0 ? days : 3) * 24 * 60 * 60 * 1000;
}

async function runPause(kind: "wait" | "approval", reason: string, answer?: { waitedMs: number } | { approved: boolean }, expiresAfterMs?: number): Promise<{ status: string; expiresAt?: string; saved?: SavedRun }> {
	try {
		const workflow = pauseWorkflow(kind, reason, expiresAfterMs);
		const held: { run?: SavedRun } = {};
		const runner = pauseRunner(held);
		const key = kind === "wait" ? "workflowResumes" : "workflowApprovals";
		const options = answer === undefined ? { input: { reason } } : { input: { reason }, metadata: { [key]: { pause: answer } } };
		const result = await runner.run(workflow, options);
		const waiting = (result.output as { waiting?: { expiresAt?: string } } | undefined)?.waiting;
		return { status: result.status, ...(waiting?.expiresAt ? { expiresAt: waiting.expiresAt } : {}), ...(result.status === "waiting" && held.run ? { saved: held.run } : {}) };
	} catch (error) {
		return { status: `error: ${error instanceof Error ? error.message : String(error)}` };
	}
}

/** The pause between two rounds: an Omega wait step around the night's own sleep. */
export async function idlePause(nightDir: string, round: number, waitMs: number, sleep: (ms: number) => Promise<void>, now: () => Date = () => new Date()): Promise<Pause> {
	const minutes = Math.round(waitMs / 60000);
	const reason = `round ${round} is done; the next look at the repository is in ${minutes} minute(s)`;
	const pause: Pause = { kind: "wait", id: `round-${round}`, reason, status: "waiting", omega: [await omegaPause("wait", reason)], at: now().toISOString() };
	const pauses = readPauses(nightDir);
	// A wait that still says waiting belongs to a start of the night that stopped during it
	for (const earlier of pauses) {
		if (earlier.kind === "wait" && earlier.status === "waiting") earlier.status = "interrupted";
	}
	pauses.push(pause);
	savePauses(nightDir, pauses);
	await sleep(waitMs);
	pause.omega.push(await omegaPause("wait", reason, { waitedMs: waitMs }));
	pause.status = "resumed";
	savePauses(nightDir, pauses);
	return pause;
}

interface Card {
	id?: string;
	status?: string;
	prNumber?: number;
	holdReason?: string;
}

/** Ask a person, once, for every pull request of the night that is still open after the Reviewer. */
export async function askPerson(nightDir: string, now: () => Date = () => new Date(), repo: string | undefined = process.env.TARGET_REPO): Promise<Pause[]> {
	const jobs = join(nightDir, "jobs");
	if (!existsSync(jobs)) return [];
	const pauses = readPauses(nightDir);
	const asked: Pause[] = [];
	for (const file of readdirSync(jobs).filter((name) => name.endsWith(".job.json")).sort((a, b) => a.localeCompare(b))) {
		const card = JSON.parse(readFileSync(join(jobs, file), "utf8")) as Card;
		if (!card.id || card.status !== "ready-for-review" || pauses.some((p) => p.kind === "approval" && p.id === card.id)) continue;
		const reason = card.holdReason ?? "the pull request is open and NightTrace may not merge it";
		const expiresMs = approvalMs();
		const omega = await runPause("approval", reason, undefined, expiresMs);
		// The waiting run's checkpoint goes to disk first: the answer resumes this same Omega run
		const kept = omega.saved ? { checkpoint: keepCheckpoint(nightDir, card.id, omega.saved), omegaRun: omega.saved.workflowRunId, expiresMs } : {};
		const pause: Pause = { kind: "approval", id: card.id, reason, status: "waiting", omega: [omega.status], at: now().toISOString(), pullRequest: card.prNumber, ...(repo ? { repo } : {}), ...(omega.expiresAt ? { expiresAt: omega.expiresAt } : {}), ...kept };
		pauses.push(pause);
		// Saved at once: a stop of the process after this line cannot lose an approval that Omega holds
		savePauses(nightDir, pauses);
		asked.push(pause);
	}
	return asked;
}

/**
 * Answer the waiting approvals of one night from what a person did in this repository:
 * MERGED is approved, CLOSED is declined, OPEN still waits.
 */
export async function settleApprovals(nightDir: string, states: Map<string, string>, repo: string | undefined = process.env.TARGET_REPO): Promise<Pause[]> {
	const pauses = readPauses(nightDir);
	const settled: Pause[] = [];
	for (const pause of pauses) {
		const state = states.get(pause.id);
		if (pause.kind !== "approval" || pause.status !== "waiting" || pause.repo !== repo || (state !== "MERGED" && state !== "CLOSED")) continue;
		const approved = state === "MERGED";
		// The answer resumes the approval's own Omega run from its checkpoint. Without one, a new run takes the answer.
		const resumed = await resumeApproval(nightDir, pause, approved);
		pause.omega.push(resumed ?? (await omegaPause("approval", pause.reason, { approved })));
		pause.resumed = resumed !== undefined;
		pause.status = approved ? "approved" : "declined";
		settled.push(pause);
		savePauses(nightDir, pauses);
	}
	return settled;
}

/** Mark, once, the approvals of one night that still wait after the time Omega gave them. */
export function markOverdue(nightDir: string, now: Date = new Date()): Pause[] {
	const pauses = readPauses(nightDir);
	const late = pauses.filter((p) => p.kind === "approval" && p.status === "waiting" && !p.overdue && p.expiresAt !== undefined && new Date(p.expiresAt).getTime() <= now.getTime());
	for (const pause of late) pause.overdue = true;
	if (late.length > 0) savePauses(nightDir, pauses);
	return late;
}

/** The nights in the same runs folder that have pauses, this night included. */
function nightsWithPauses(nightDir: string): string[] {
	const runs = dirname(nightDir);
	if (!existsSync(runs)) return [];
	return readdirSync(runs).sort((a, b) => a.localeCompare(b)).map((night) => join(runs, night)).filter((dir) => existsSync(join(dir, PAUSES_FILE)));
}

/** The state of every NightTrace pull request of the target repository, by job id. Empty when no repository is set. */
export async function prStatesFromGitHub(repo: string | undefined = process.env.TARGET_REPO): Promise<Map<string, string>> {
	if (!repo) return new Map();
	const { runGh } = await import("./agents/jobs.js");
	const { jobIdsWithPr } = await import("./agents/lead.js");
	const list = await runGh(".", ["pr", "list", "--repo", repo, "--state", "all", "--limit", "200", "--json", "headRefName,state"], 30000);
	return jobIdsWithPr(list.code === 0 ? list.stdout : "");
}

/**
 * The approvals step as an Omega tool. It answers the approvals a person decided, of this night and of earlier
 * nights, and asks for the pull requests that are still open. Without the pull request states nothing is answered.
 */
export function createApprovalsTool(nightDir: string, deps: { prStates?: () => Promise<Map<string, string>>; now?: () => Date } = {}) {
	return tool({
		name: "approvals",
		description: "Ask a person for every pull request that waits, and note what the person decided.",
		inputSchema: {},
		execute: async () => {
			let states = new Map<string, string>();
			try {
				states = deps.prStates ? await deps.prStates() : states;
			} catch {
				// without the states every approval keeps waiting
			}
			let answered = 0;
			let overdue = 0;
			for (const dir of nightsWithPauses(nightDir)) {
				for (const pause of await settleApprovals(dir, states)) {
					answered++;
					await appendLog("NightTrace", `a person ${pause.status === "approved" ? "merged" : "closed"} the pull request of ${pause.id}: Omega approval ${pause.status} (${pause.omega[pause.omega.length - 1]})${pause.resumed ? ", by resuming the waiting Omega run from its checkpoint" : ""}`);
				}
			}
			for (const dir of nightsWithPauses(nightDir)) {
				for (const pause of markOverdue(dir)) {
					overdue++;
					await appendLog("NightTrace", `${pause.id} is overdue: its pull request waits for a person since ${pause.at.slice(0, 10)}, longer than Omega's expiry of the approval (${pause.expiresAt})`);
				}
			}
			const asked = await askPerson(nightDir, deps.now);
			for (const pause of asked) {
				await appendLog("NightTrace", `${pause.id} waits for a person: ${pause.reason} (Omega approval step: ${pause.omega[0]})`);
			}
			return { status: "ok", asked: asked.length, answered, overdue };
		},
	});
}
