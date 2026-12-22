/**
 * The Auditor: the agent that rechecks what NightTrace already merged.
 *
 * It reads the merged pull requests of the fork, runs the checks of src/merge-checks.ts on each and saves one record
 * per merge. The verdict comes from code. What the Auditor may never do is merge: it only reads and reports here.
 *
 * An error in one audit never stops the others or the night: it is logged and the audit stays unfinished.
 *
 * Outside a night: npm run audit -- --target <path to the fork> [--pr 2,3,5] [--night <name>] [--fast]
 * It takes the night lock, so it never runs beside a night.
 */
import { resolve, basename, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { breakTest } from "../break-test.js";
import { loadLessons, type Lesson } from "../lessons.js";
import { purposeCheck } from "../purpose-check.js";
import { takeLock, releaseLock } from "../lock.js";
import { appendLog } from "../log.js";
import { auditLine, emptyChecks, findAudit, finished, guardsCheck, issueClosedCheck, mainGateCheck, needsRevert, notRun, saveAudit, verdictOf, type CheckName, type CheckResult, type MergeAudit } from "../merge-checks.js";
import { readGateEvidence, type QualityGateSnapshot } from "../quality-gate.js";
import { runCommand } from "../run.js";
import { findGh, findGit, isForkRemote } from "../tools.js";

type Run = typeof runCommand;
const BRANCH_PREFIX = "nighttrace/";

export interface MergedPr {
	number: number;
	title: string;
	jobId: string;
	mergeSha: string;
}

export interface AuditDeps {
	/** The folder of the fork's checkout. Only read. */
	target: string;
	repo: string;
	projectKey: string;
	nightDir: string;
	lessons: Lesson[];
	run: Run;
	git: string;
	fetchFn: typeof fetch;
	/** The checks that are built later: the break test and the purpose question. Without them the check stays NOT_RUN. */
	testsReach?: (pr: MergedPr, diff: string) => Promise<CheckResult>;
	purpose?: (pr: MergedPr, diff: string) => Promise<CheckResult>;
	now?: () => Date;
}

/** The job a NightTrace branch was for, or "" for a branch NightTrace did not make. */
export function jobIdOfBranch(branch: string): string {
	return branch.startsWith(BRANCH_PREFIX) ? branch.slice(BRANCH_PREFIX.length) : "";
}

/** The pull requests NightTrace merged on a fork, newest first. An empty list when GitHub cannot be asked. */
export async function listMerged(repo: string, run: Run = runCommand, gh: string | undefined = findGh()): Promise<MergedPr[]> {
	if (!gh) return [];
	const result = await run(gh, ["pr", "list", "--repo", repo, "--state", "merged", "--limit", "200", "--json", "number,title,headRefName,mergeCommit"], { timeout: 60_000 });
	if (result.exitCode !== 0) return [];
	let rows: { number?: number; title?: string; headRefName?: string; mergeCommit?: { oid?: string } }[];
	try {
		rows = JSON.parse(result.stdout);
	} catch {
		return [];
	}
	return rows
		.map((row) => ({ number: Number(row.number), title: String(row.title ?? ""), jobId: jobIdOfBranch(String(row.headRefName ?? "")), mergeSha: String(row.mergeCommit?.oid ?? "") }))
		.filter((pr) => pr.jobId !== "" && /^[0-9a-f]{40}$/.test(pr.mergeSha) && Number.isInteger(pr.number))
		.sort((a, b) => b.number - a.number);
}

/** What the merge changed, as "git diff -U0" of its one commit; undefined when git cannot give it. */
export async function mergedDiff(deps: Pick<AuditDeps, "target" | "run" | "git">, mergeSha: string): Promise<string | undefined> {
	const result = await deps.run(deps.git, ["diff", "-U0", `${mergeSha}^`, mergeSha], { cwd: deps.target, timeout: 60_000 });
	return result.exitCode === 0 ? result.stdout : undefined;
}

/** True when SonarQube's analysed commit is the merge commit or a later one; undefined when git cannot tell. */
export async function analysisCovers(deps: Pick<AuditDeps, "target" | "run" | "git">, mergeSha: string, analysedSha: string | undefined): Promise<boolean | undefined> {
	if (!analysedSha) return undefined;
	const result = await deps.run(deps.git, ["merge-base", "--is-ancestor", mergeSha, analysedSha], { cwd: deps.target, timeout: 30_000 });
	if (result.exitCode === 0) return true;
	return result.exitCode === 1 ? false : undefined;
}

/**
 * Audit one merge. Checks that already have a result are kept, the others run, and the record is saved after each,
 * so a restart goes on where the last one stopped.
 */
export async function auditOne(pr: MergedPr, deps: AuditDeps, main: { snapshot?: QualityGateSnapshot; reason: string }): Promise<MergeAudit> {
	const before = findAudit(deps.nightDir, deps.repo, pr.number);
	const audit: MergeAudit = before ?? { repo: deps.repo, pr: pr.number, jobId: pr.jobId, mergeSha: pr.mergeSha, title: pr.title, checks: emptyChecks(), verdict: "UNKNOWN", needsRevert: false, tries: 0, auditedAt: "" };
	if (finished(audit)) return audit;
	audit.tries += 1;
	const diff = await mergedDiff(deps, pr.mergeSha);
	const later = (check: ((pr: MergedPr, diff: string) => Promise<CheckResult>) | undefined) => (check && diff ? check(pr, diff) : Promise.resolve(notRun("this check was not part of this run")));
	const steps: Record<CheckName, () => Promise<CheckResult>> = {
		guards: async () => guardsCheck(diff, deps.lessons),
		issueClosed: async () => issueClosedCheck(pr.jobId, await analysisCovers(deps, pr.mergeSha, main.snapshot?.analysedSha), deps.fetchFn),
		mainGate: async () => mainGateCheck(main.snapshot, main.reason),
		testsReach: () => later(deps.testsReach),
		purpose: () => later(deps.purpose),
	};
	for (const name of Object.keys(steps) as CheckName[]) {
		if (audit.checks[name].state !== "NOT_RUN") continue;
		try {
			audit.checks[name] = await steps[name]();
		} catch (error) {
			audit.checks[name] = notRun(`the check failed with an error: ${error instanceof Error ? error.message : String(error)}`);
		}
		audit.verdict = verdictOf(audit.checks);
		audit.needsRevert = needsRevert(audit.checks);
		audit.auditedAt = (deps.now?.() ?? new Date()).toISOString();
		saveAudit(deps.nightDir, audit);
	}
	return audit;
}

/** Audit the merges of a fork, newest first, at most "max" that are not finished yet. One audit's error never stops the next. */
export async function auditMerges(deps: AuditDeps, merged: MergedPr[], max: number): Promise<MergeAudit[]> {
	const todo = merged.filter((pr) => {
		const before = findAudit(deps.nightDir, deps.repo, pr.number);
		return !before || !finished(before);
	}).slice(0, max);
	if (todo.length === 0) return [];
	const main = await readGateEvidence(deps.projectKey, "", deps.fetchFn).catch(() => ({ snapshot: undefined, reason: "SonarQube could not be asked" }));
	const done: MergeAudit[] = [];
	for (const pr of todo) {
		try {
			const audit = await auditOne(pr, deps, main);
			done.push(audit);
			await appendLog("Auditor", auditLine(audit));
		} catch (error) {
			await appendLog("Auditor", `${deps.repo} #${pr.number}: the audit failed and is left for the next round (${error instanceof Error ? error.message : String(error)})`);
		}
	}
	return done;
}

/** "owner/name" of the fork a checkout comes from, or "" when its origin is not one of NightTrace's forks. */
export async function forkOf(target: string, run: Run = runCommand, git: string | undefined = findGit()): Promise<string> {
	if (!git) return "";
	const result = await run(git, ["remote", "get-url", "origin"], { cwd: target, timeout: 10_000 });
	const url = result.stdout.trim();
	if (result.exitCode !== 0 || !isForkRemote(url)) return "";
	return url.split("github.com").pop()?.slice(1).split(".git")[0] ?? "";
}

function argument(name: string): string | undefined {
	return process.argv.find((value, i, all) => all[i - 1] === name);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const target = argument("--target") ?? process.env.TARGET ?? "";
	const git = findGit();
	const repo = target && git ? await forkOf(target) : "";
	if (!repo || !git) {
		console.error("Usage: npm run audit -- --target <path to a fork NightTrace works on> [--pr 2,3,5] [--night <name>]");
		process.exit(2);
	}
	const base = resolve(process.env.NIGHTTRACE_RUNS_DIR || "runs");
	const nightDir = resolve(base, basename(argument("--night") ?? "audit"));
	if (!nightDir.startsWith(base + sep)) {
		console.error("the night's name is not a folder name");
		process.exit(2);
	}
	const lockPath = `${base}/night.lock`;
	const busy = takeLock(lockPath);
	if (busy) {
		console.error(`a night is running (${busy}); the audit waits for it to end`);
		process.exit(1);
	}
	process.on("exit", () => releaseLock(lockPath));
	const wanted = (argument("--pr") ?? "").split(",").map(Number).filter((n) => Number.isInteger(n) && n > 0);
	await runCommand(git, ["fetch", "--quiet", "origin"], { cwd: target, timeout: 120_000 });
	const merged = (await listMerged(repo)).filter((pr) => wanted.length === 0 || wanted.includes(pr.number));
	const projectKey = argument("--project") ?? repo.replace("/", "_");
	const testsReach = (pr: MergedPr, diff: string) => breakTest(pr.jobId, pr.mergeSha, diff, { target, tree: `${nightDir}/audit-tree/pr-${pr.number}`, git });
	// --fast leaves out the question to Tirion, which takes minutes per merge
	const purpose = process.argv.includes("--fast") ? undefined : (pr: MergedPr, diff: string) => purposeCheck(pr, diff, { target, nightDir, git });
	const audits = await auditMerges({ target, repo, projectKey, nightDir, lessons: loadLessons(), run: runCommand, git, fetchFn: fetch, testsReach, purpose }, merged, merged.length);
	for (const audit of audits) console.log(auditLine(audit));
	const tally = (verdict: string) => audits.filter((audit) => audit.verdict === verdict).length;
	console.log(`${audits.length} merge(s) audited on ${repo}: ${tally("SOUND")} sound, ${tally("SUSPECT")} suspect, ${tally("BAD")} bad, ${tally("UNKNOWN")} unknown. Saved in ${nightDir}/merge-audit.json`);
	process.exit(0);
}
