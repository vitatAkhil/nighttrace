/**
 * The Auditor as a step of the night.
 *
 * After the Reviewer, every round rechecks a few of the pull requests NightTrace already merged on the fork
 * (src/agents/auditor.ts). The records are kept in runs/<night>/merge-audit.json.
 *
 * When a merge should be undone (the verdict is BAD, or both weak signals fail):
 *   - the finding is written to Omega's memory, tagged "lesson", so a later night knows it
 *   - Tirion is asked for a lesson, and code proves it; a proposal waits for a person (src/lesson-proposal.ts)
 *   - only with NIGHT_AUDIT_REVERTS=on, a pull request that undoes the merge is opened on the branch
 *     nighttrace-revert/pr-<n>. It is never merged here, and the Reviewer does not look at that branch
 *
 * What the Auditor may do is in the access policy (src/access.ts): push a revert branch and open a pull request.
 * It may never merge. Every outside action goes through Omega's side-effect ledger, so a restart does not repeat it.
 *
 * An error here never stops the night: it is logged, and the next round tries again.
 *
 * Settings: NIGHT_AUDITOR (on; off skips the step), NIGHT_AUDIT_MAX (3 merges a round), NIGHT_AUDIT_REVERTS (off).
 */
import { FileMemoryStore, tool } from "@future-agi/omega-core";
import { basename } from "node:path";
import { allowed } from "./access.js";
import { auditMerges, forkOf, listMerged, mergedDiff, type AuditDeps, type MergedPr } from "./agents/auditor.js";
import { breakTest } from "./break-test.js";
import { once } from "./effects.js";
import { tirionAsks } from "./lesson-cli.js";
import { nightLessons } from "./lesson-guard.js";
import { PROPOSAL_DIR, proposeLesson } from "./lesson-proposal.js";
import { appendLog } from "./log.js";
import { memoryFile, memoryRepo } from "./memory.js";
import { readAudits, type MergeAudit } from "./merge-checks.js";
import { purposeCheck } from "./purpose-check.js";
import { runCommand } from "./run.js";
import { readState } from "./state.js";
import { findGh, findGit, findTirion } from "./tools.js";

const NL = String.fromCharCode(10);
export const AUDIT_TOOL = "audit-merges";
export const REVERT_PREFIX = "nighttrace-revert/";
export const LESSON_TAG = "lesson";
export const DEFAULT_AUDIT_MAX = 3;

/** The Auditor runs unless NIGHT_AUDITOR is off. */
export function auditorOn(setting: string | undefined = process.env.NIGHT_AUDITOR): boolean {
	return setting !== "off";
}

/** Revert pull requests are opened only when NIGHT_AUDIT_REVERTS is on. */
export function revertsOn(setting: string | undefined = process.env.NIGHT_AUDIT_REVERTS): boolean {
	return setting === "on";
}

/** How many merges one round audits: NIGHT_AUDIT_MAX, a whole number from 1 to 20, or 3. */
export function auditMax(setting: string | undefined = process.env.NIGHT_AUDIT_MAX): number {
	const n = Number(setting);
	return Number.isInteger(n) && n >= 1 && n <= 20 ? n : DEFAULT_AUDIT_MAX;
}

/** The branch of the pull request that undoes a merge. It never starts with "nighttrace/", so the Reviewer never merges it. */
export function revertBranch(pr: number): string {
	return `${REVERT_PREFIX}pr-${Math.trunc(pr)}`;
}

/** What the audit found against a merge, in one line. */
export function findingOf(audit: MergeAudit): string {
	return Object.entries(audit.checks).filter(([, check]) => check.state === "FAIL").map(([name, check]) => `${name}: ${check.detail}`).join("; ");
}

/** Write a merge that should be undone to Omega's memory, once. True when it was new. */
export async function rememberFinding(nightDir: string, target: string, audit: MergeAudit): Promise<boolean> {
	try {
		const store = new FileMemoryStore(memoryFile(nightDir), { encryption: false });
		const repo = memoryRepo(target);
		const key = `pr-${audit.pr}`;
		const known = (await store.list("workspace")).some((record) => record.workspaceId === repo && record.tags.includes(LESSON_TAG) && record.tags.includes(key));
		if (known) return false;
		await store.put({
			kind: "episodic",
			scope: "workspace",
			workspaceId: repo,
			content: `${basename(nightDir)}: the merged pull request #${audit.pr} (${audit.title}) should be undone. ${findingOf(audit)}`,
			tags: [LESSON_TAG, key],
			importance: 0.9,
			metadata: { repo: audit.repo, pr: audit.pr, jobId: audit.jobId, night: basename(nightDir), verdict: audit.verdict, finding: findingOf(audit) },
		});
		return true;
	} catch {
		return false;
	}
}

type Run = typeof runCommand;
const acted = new Set<string>();

export interface RevertDeps {
	nightDir: string;
	target: string;
	repo: string;
	git: string;
	gh: string;
	run: Run;
}

async function openRevert(audit: MergeAudit, deps: RevertDeps, branch: string, job: string): Promise<string> {
	const tree = `${deps.nightDir}/audit-tree/revert-${audit.pr}`;
	const git = (args: string[], cwd: string = deps.target) => deps.run(deps.git, args, { cwd, timeout: 120_000 });
	const head = await git(["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
	const base = (head.exitCode === 0 ? head.stdout.trim().split("/").pop() : "") || "master";
	await git(["worktree", "remove", "--force", tree]);
	if ((await git(["worktree", "add", "--force", "-B", branch, tree, `origin/${base}`])).exitCode !== 0) return "no revert: a copy of the repository could not be made";
	try {
		const parents = (await git(["rev-list", "--parents", "-n", "1", audit.mergeSha])).stdout.trim().split(" ").length - 1;
		const undone = await git(["revert", "--no-edit", ...(parents > 1 ? ["-m", "1"] : []), audit.mergeSha], tree);
		if (undone.exitCode !== 0) return "no revert: the merge cannot be undone cleanly, so a person must do it";
		if (!(await allowed(deps.nightDir, "Auditor", "push", "branch", branch, job))) return "no revert: the access policy does not allow the push";
		if ((await git(["push", "origin", `${branch}:${branch}`], tree)).exitCode !== 0) return "no revert: the branch could not be pushed";
		const body = [
			`This undoes the merged pull request #${audit.pr} (${audit.title}).`,
			"",
			`NightTrace's Auditor rechecked that merge and found: ${findingOf(audit)}`,
			"",
			"A person decides: NightTrace never merges this pull request.",
		].join(NL);
		const created = await deps.run(deps.gh, ["pr", "create", "--repo", deps.repo, "--base", base, "--head", branch, "--title", `Undo #${audit.pr}: ${audit.title}`.slice(0, 120), "--body", body], { cwd: tree, timeout: 60_000 });
		return created.exitCode === 0 ? `revert proposed: ${created.stdout.trim().split(NL).pop() ?? ""}` : "no revert: the pull request could not be opened";
	} finally {
		await git(["worktree", "remove", "--force", tree]);
	}
}

/** Open a pull request that undoes one merge, at most once. It is never merged here. Says what happened. */
export async function proposeRevert(audit: MergeAudit, deps: RevertDeps): Promise<string> {
	const branch = revertBranch(audit.pr);
	const job = `revert-pr-${audit.pr}`;
	if (!(await allowed(deps.nightDir, "Auditor", "open", "pull-request", branch, job))) return "no revert: the access policy does not allow it";
	let said = "no revert: it was proposed before";
	await once(deps.nightDir, job, "revert-pr", { repo: deps.repo, pr: audit.pr, sha: audit.mergeSha }, async () => {
		said = await openRevert(audit, deps, branch, job);
	});
	return said;
}

export interface RoundParts {
	repo: string;
	projectKey: string;
	git: string;
	gh: string;
	run: Run;
	fetchFn: typeof fetch;
	merged: MergedPr[];
	max: number;
	reverts: boolean;
	testsReach?: AuditDeps["testsReach"];
	purpose?: AuditDeps["purpose"];
	/** Asks Tirion for a lesson about one merge. Without it no lesson is proposed. */
	ask?: (pr: number) => (prompt: string, round: number) => Promise<string>;
}

export interface RoundResult {
	status: string;
	audited: number;
	sound: number;
	suspect: number;
	bad: number;
	unknown: number;
	reverts: number;
	proposals: number;
}

/** One round of the Auditor: audit a few merges, and act on the ones that should be undone. */
export async function auditRound(nightDir: string, target: string, parts: RoundParts): Promise<RoundResult> {
	const lessons = nightLessons();
	const { repo, git, run } = parts;
	const audits = await auditMerges({ target, repo, projectKey: parts.projectKey, nightDir, lessons, run, git, fetchFn: parts.fetchFn, testsReach: parts.testsReach, purpose: parts.purpose }, parts.merged, parts.max);
	const diffOf = async (sha: string) => (await mergedDiff({ target, run, git }, sha)) ?? "";
	let reverts = 0, proposals = 0;
	for (const audit of audits.filter((one) => one.needsRevert)) {
		// An audit that is not finished comes back in the next round: act on its finding only once
		const key = [nightDir, repo, audit.pr].join(" ");
		if (acted.has(key)) continue;
		acted.add(key);
		if (await rememberFinding(nightDir, target, audit)) await appendLog("Auditor", `${repo} #${audit.pr}: written to Omega's memory as a finding`);
		if (parts.reverts) {
			const said = await proposeRevert(audit, { nightDir, target, repo, git, gh: parts.gh, run });
			if (said.startsWith("revert proposed")) reverts++;
			await appendLog("Auditor", `${repo} #${audit.pr}: ${said}`);
		} else {
			await appendLog("Auditor", `${repo} #${audit.pr} should be undone. No pull request is opened for that (NIGHT_AUDIT_REVERTS is not on): a person decides`);
		}
		if (!parts.ask) continue;
		const others = readAudits(nightDir).filter((other) => other.repo === repo && other.pr !== audit.pr);
		const diffs = async (list: MergeAudit[]) => (await Promise.all(list.map((other) => diffOf(other.mergeSha)))).filter((diff) => diff !== "");
		const result = await proposeLesson(audit, await diffOf(audit.mergeSha), {
			nightDir, night: basename(nightDir), lessons, ask: parts.ask(audit.pr),
			sound: await diffs(others.filter((other) => other.verdict === "SOUND")),
			bad: await diffs(others.filter((other) => other.needsRevert)),
		});
		if (result.status === "proposed") proposals++;
		await appendLog("Auditor", `${repo} #${audit.pr}: lesson ${result.status}, ${result.detail}`);
	}
	const tally = (verdict: string) => audits.filter((audit) => audit.verdict === verdict).length;
	return { status: "ok", audited: audits.length, sound: tally("SOUND"), suspect: tally("SUSPECT"), bad: tally("BAD"), unknown: tally("UNKNOWN"), reverts, proposals };
}

/** A round with the real tools of this computer. */
async function realRound(nightDir: string, target: string): Promise<RoundResult | { status: string }> {
	const git = findGit();
	const gh = findGh();
	const tirion = findTirion();
	const repo = git ? await forkOf(target) : "";
	if (!git || !gh || !repo) return { status: "skipped" };
	await runCommand(git, ["fetch", "--quiet", "origin"], { cwd: target, timeout: 120_000 });
	return auditRound(nightDir, target, {
		repo, git, gh, run: runCommand, fetchFn: fetch,
		projectKey: process.env.SONAR_PROJECT_KEY ?? repo.replace("/", "_"),
		merged: await listMerged(repo),
		max: auditMax(),
		reverts: revertsOn(),
		testsReach: (pr, diff) => breakTest(pr.jobId, pr.mergeSha, diff, { target, tree: `${nightDir}/audit-tree/pr-${pr.number}`, git }),
		purpose: tirion ? (pr, diff) => purposeCheck(pr, diff, { target, nightDir, git }) : undefined,
		ask: tirion ? (pr) => tirionAsks(tirion, `${nightDir}/${PROPOSAL_DIR}/work`, pr) : undefined,
	});
}

/** The night's tool "audit-merges". Whatever happens in it, the night goes on. */
export function createAuditTool(nightDir: string, round: (nightDir: string, target: string) => Promise<RoundResult | { status: string }> = realRound) {
	return tool({
		name: AUDIT_TOOL,
		description: "Recheck pull requests NightTrace already merged on the fork, and report the ones that should be undone. It never merges.",
		inputSchema: {},
		execute: async () => {
			if (!auditorOn()) return { status: "off" };
			const state = readState<{ target?: string }>(`${nightDir}/state.json`);
			if (!state?.target) return { status: "skipped" };
			try {
				return await round(nightDir, state.target);
			} catch (error) {
				await appendLog("Auditor", `the audit stopped with an error, and the night goes on: ${error instanceof Error ? error.message : String(error)}`);
				return { status: "error" };
			}
		},
	});
}
