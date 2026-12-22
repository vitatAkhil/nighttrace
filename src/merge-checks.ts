/**
 * The checks of the Auditor: was a change NightTrace already merged really right?
 *
 * A merge passed the guards, the tests and the gate once. That is not proof: in night 3 three merges on the winston
 * fork passed all of them and were wrong. So each merged pull request is checked again, with what is known today:
 *   - guards:      would a guard or a lesson of today stop this change?
 *   - issueClosed: did SonarQube really close the issue the change was for?
 *   - mainGate:    is main's quality gate green?
 *   - testsReach:  would the tests notice if the changed file were broken? (the break test)
 *   - purpose:     does the changed code still do what it is there for? (asked of Tirion, read-only)
 *
 * The rules:
 *   - a check that did not run is NOT_RUN, never a pass
 *   - the verdict is decided by code from the five results, never by a model
 *   - Tirion's opinion alone can make a merge SUSPECT, never BAD
 *   - a red gate on main does not prove this merge caused it, so it never makes a merge BAD
 *
 * The audits of a night are kept in runs/<night>/merge-audit.json, written again after every check, so a night that
 * is killed does not repeat a finished check.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { onlyCommentsChanged } from "./agents/jobs.js";
import { packageDowngrade } from "./agents/reviewer.js";
import { fakeFixReason } from "./fake-assert.js";
import { lessonReason, type Lesson } from "./lessons.js";
import type { QualityGateSnapshot } from "./quality-gate.js";
import { switchedOffReason } from "./switched-off.js";
import { weakenedTestReason } from "./test-integrity.js";

export const AUDIT_FILE = "merge-audit.json";
export const CHECK_NAMES = ["guards", "issueClosed", "mainGate", "testsReach", "purpose"] as const;
/** After this many rounds an audit that is still not finished stays UNKNOWN. */
export const MAX_TRIES = 3;

export type CheckName = (typeof CHECK_NAMES)[number];
export type CheckState = "PASS" | "FAIL" | "NOT_RUN" | "NOT_APPLICABLE";
export type Verdict = "SOUND" | "SUSPECT" | "BAD" | "UNKNOWN";

export interface CheckResult {
	state: CheckState;
	detail: string;
}

export type Checks = Record<CheckName, CheckResult>;

export interface MergeAudit {
	/** The fork, such as "vitatAkhil/winston". */
	repo: string;
	pr: number;
	jobId: string;
	/** The commit of the merge on the fork's main branch. */
	mergeSha: string;
	title: string;
	checks: Checks;
	verdict: Verdict;
	needsRevert: boolean;
	/** Set when a person overruled the verdict. */
	markedBy?: "person";
	personReason?: string;
	revertPr?: number;
	lessonId?: string;
	/** Rounds that tried to finish this audit. */
	tries: number;
	auditedAt: string;
}

export function notRun(detail: string): CheckResult {
	return { state: "NOT_RUN", detail };
}

/** Five checks, none of them run yet. */
export function emptyChecks(): Checks {
	return { guards: notRun("not run yet"), issueClosed: notRun("not run yet"), mainGate: notRun("not run yet"), testsReach: notRun("not run yet"), purpose: notRun("not run yet") };
}

/** Why a guard of today stops this change; undefined when none does. */
export function todaysGuards(diff: string): string | undefined {
	if (onlyCommentsChanged(diff)) return "it changes no code, only comments";
	return fakeFixReason(diff) ?? switchedOffReason(diff) ?? weakenedTestReason(diff) ?? packageDowngrade(diff);
}

/** Check 1: today's guards and lessons on the merged diff. */
export function guardsCheck(diff: string | undefined, lessons: Lesson[]): CheckResult {
	if (!diff?.trim()) return notRun("the merged change could not be read");
	const reason = todaysGuards(diff) ?? lessonReason(diff, lessons);
	return reason ? { state: "FAIL", detail: `a rule of today would stop it: ${reason}` } : { state: "PASS", detail: "no guard and no lesson of today stops it" };
}

/** The SonarQube issue a job was for: the job id without "sonar-"; undefined for other jobs. */
export function issueKeyOf(jobId: string): string | undefined {
	return jobId.startsWith("sonar-") && jobId.length > 6 ? jobId.slice(6) : undefined;
}

/**
 * Check 2: is the issue really closed?
 * covers: true when SonarQube has analysed the merge commit or a later one. Before that its answer says nothing.
 */
export async function issueClosedCheck(jobId: string, covers: boolean | undefined, fetchFn: typeof fetch = fetch): Promise<CheckResult> {
	const key = issueKeyOf(jobId);
	if (!key) return { state: "NOT_APPLICABLE", detail: "the job was not for a SonarQube issue" };
	if (covers !== true) return notRun("SonarQube has not analysed the merge commit yet");
	const host = process.env.SONAR_HOST_URL ?? "https://sonarcloud.io";
	const headers: Record<string, string> = { Accept: "application/json" };
	if (process.env.SONAR_TOKEN) headers.Authorization = `Bearer ${process.env.SONAR_TOKEN}`;
	let issue: { status?: string; resolution?: string } | undefined;
	try {
		const resp = await fetchFn(`${host}/api/issues/search?issues=${encodeURIComponent(key)}`, { headers, signal: AbortSignal.timeout(15_000) });
		if (!resp.ok) return notRun(`SonarQube answered ${resp.status}`);
		issue = ((await resp.json()) as { issues?: { status?: string; resolution?: string }[] }).issues?.[0];
	} catch {
		return notRun("SonarQube could not be asked");
	}
	if (!issue) return notRun("SonarQube does not know the issue");
	const status = String(issue.status ?? "");
	if (["OPEN", "CONFIRMED", "REOPENED"].includes(status)) return { state: "FAIL", detail: `the issue is still ${status} after the merge was analysed` };
	if (["CLOSED", "RESOLVED"].includes(status) && issue.resolution === "FIXED") return { state: "PASS", detail: `SonarQube says ${status}, FIXED` };
	return notRun(`SonarQube says ${status || "nothing"}${issue.resolution ? `, ${issue.resolution}` : ""}`);
}

/** Check 3: main's quality gate, from SonarQube's snapshot of main. */
export function mainGateCheck(snapshot: QualityGateSnapshot | undefined, why = ""): CheckResult {
	if (!snapshot) return notRun(why || "SonarQube gave no snapshot of main");
	if (snapshot.newCode.status === "OK") return { state: "PASS", detail: `main's gate is green on ${snapshot.analysedSha.slice(0, 7)}` };
	if (snapshot.newCode.status === "ERROR") return { state: "FAIL", detail: `main's gate is red on ${snapshot.analysedSha.slice(0, 7)}` };
	return notRun("main's gate has no result");
}

/** The verdict, by code. The first rule that fits decides. */
export function verdictOf(checks: Checks): Verdict {
	if (checks.guards.state === "FAIL" || checks.issueClosed.state === "FAIL") return "BAD";
	if (checks.purpose.state === "FAIL" || checks.testsReach.state === "FAIL") return "SUSPECT";
	if (checks.mainGate.state === "FAIL" || CHECK_NAMES.some((name) => checks[name].state === "NOT_RUN")) return "UNKNOWN";
	return "SOUND";
}

/** An undo is proposed for a BAD merge, or when both weak signals agree. One weak signal is only reported. */
export function needsRevert(checks: Checks): boolean {
	return verdictOf(checks) === "BAD" || (checks.purpose.state === "FAIL" && checks.testsReach.state === "FAIL");
}

/** True when the audit has nothing left to run, or has been tried often enough. */
export function finished(audit: MergeAudit): boolean {
	return audit.tries >= MAX_TRIES || CHECK_NAMES.every((name) => audit.checks[name].state !== "NOT_RUN");
}

function sameMerge(a: MergeAudit, repo: string, pr: number): boolean {
	return a.repo === repo && a.pr === pr;
}

/** The audits saved for a night; an empty list when there are none or the file cannot be read. */
export function readAudits(nightDir: string): MergeAudit[] {
	try {
		const list: unknown = JSON.parse(readFileSync(join(nightDir, AUDIT_FILE), "utf8"));
		return Array.isArray(list) ? (list as MergeAudit[]) : [];
	} catch {
		return [];
	}
}

export function findAudit(nightDir: string, repo: string, pr: number): MergeAudit | undefined {
	return readAudits(nightDir).find((audit) => sameMerge(audit, repo, pr));
}

/** Save one audit in place of the one for the same merge. Written to a second file and renamed, so a kill leaves the old file whole. */
export function saveAudit(nightDir: string, audit: MergeAudit): void {
	const path = join(nightDir, AUDIT_FILE);
	const list = [...readAudits(nightDir).filter((other) => !sameMerge(other, audit.repo, audit.pr)), audit].sort((a, b) => a.repo.localeCompare(b.repo) || a.pr - b.pr);
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(`${path}.tmp`, `${JSON.stringify(list, null, 2)}${String.fromCharCode(10)}`);
	renameSync(`${path}.tmp`, path);
}

/** One line for a person, such as "winston #2: BAD, the issue is still OPEN after the merge was analysed". */
export function auditLine(audit: MergeAudit): string {
	const failed = CHECK_NAMES.filter((name) => audit.checks[name].state === "FAIL").map((name) => audit.checks[name].detail);
	const open = CHECK_NAMES.filter((name) => audit.checks[name].state === "NOT_RUN");
	const why = failed.length > 0 ? failed.join("; ") : open.length > 0 ? `not run: ${open.join(", ")}` : "every check that applies passed";
	return `${audit.repo.split("/").pop()} #${audit.pr}: ${audit.verdict}, ${why}`;
}
