/**
 * Morning Brief: the facts of one night for the person who takes over in the morning, read from saved job state (not written by a model).
 * The same facts become the HTML email (brief-email.ts, with the short lines of brief-lines.ts) and Discord and Slack messages (brief-chat.ts).
 * Verified comes only from each job's evidence (evidence.ts): 3 passing test runs, the guard and SonarQube's gate on the exact commit
 * the Checker pushed. A job's status (merged, waiting for review) is never taken as proof.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename } from "node:path";
import { readStarts } from "./starts.js";
import { toIsoWithTz } from "./log.js";
import { omegaFacts, restarts, testRunsInLog, type OmegaFacts, type Restart } from "./brief-facts.js";
import { approvalFacts, longestStretchMs, receiptFacts, type ApprovalFacts, type ReceiptFacts } from "./brief-proof.js";
import { readGateResult, statusWord } from "./main-gate.js";
import { safetyFacts, type SafetyFacts } from "./brief-safety.js";
import { learnedFacts, type LearnedFacts } from "./brief-learned.js";
import { verifiedByEvidence, type JobEvidence } from "./evidence.js";

/** A job record as the Brief reads it. */
interface BriefJob {
	id: string;
	title: string;
	status: string;
	riskScore?: number;
	prNumber?: number;
	gaveUpReason?: string;
	testResultsData?: { passed: boolean }[];
	testResults?: { passed: boolean }[];
	evidence?: JobEvidence;
}

/** The facts of one night. */
export interface Brief {
	repo: string;
	night: string;
	date: string;
	duration: string;
	starts: number;
	jobs: number;
	/** Jobs whose evidence shows 3 passing test runs, the guard and the gate on one commit. */
	verified: number;
	merged: number;
	prs: number;
	testsPassed: number;
	testsRun: number;
	issuesStart?: number;
	issuesEnd?: number;
	gaveUp: number;
	needsPerson: number;
	/** The open pull requests: a person must review it, or SonarQube's gate has not passed yet. */
	waiting: { pr: number; risk: number; title: string; reason: "person" | "gate" }[];
	/** The time of the brief, ISO with the night's time zone (the banner shows its day). */
	morning: string;
	mergedPackages: number;
	mergedSonar: number;
	/** PRs whose evidence shows SonarQube's gate passed on the exact commit the Checker pushed (new code: SonarQube's PR gate). */
	gatePassed: number;
	/** Why each job that gave up did so. */
	skipReasons: string[];
	restarts: Restart[];
	/** The name for the greeting (MAIL_NAME), or "". */
	name: string;
	links: { brief?: string; prs: string; sonar?: string; logs: string };
	/** Main's quality gate at the end of the night, from the saved evidence (gate-end-result.json); undefined when none was kept. */
	mainGate?: { verdict: string; newCode: string; overall: string; sha: string };
	/** What Omega recorded for the night (trace.json and journal.jsonl); undefined when there is no trace. */
	omega?: OmegaFacts;
	/** The proof receipts Omega's store holds for the night, by status; undefined when the night saved none. */
	receipts?: ReceiptFacts;
	/** The approvals Omega holds for a person, by state; undefined when the night asked for none. */
	approvals?: ApprovalFacts;
	/** The night's safety records (brief-safety.ts): the guard evaluation, access decisions, outside actions, tokens and cut-off runs. */
	safety?: SafetyFacts;
	/** What the Auditor's records say (brief-learned.ts): merges rechecked, merges to undo, lessons that wait for a person. */
	learned?: LearnedFacts;
	/** The longest stretch the night process ran without a stop, such as "7h 03m". */
	longest?: string;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** Job records of the night: one per id, and the .job.json file wins. */
function readJobs(nightDir: string): BriefJob[] {
	const dir = `${nightDir}/jobs`;
	if (!existsSync(dir)) return [];
	const byId = new Map<string, BriefJob>();
	for (const f of readdirSync(dir)) {
		if (!f.endsWith(".json") || f.includes(".tirion.")) continue;
		try {
			const job = JSON.parse(readFileSync(`${dir}/${f}`, "utf8")) as BriefJob;
			if (job.status === undefined) continue;
			if (!byId.has(job.id) || f.endsWith(".job.json")) byId.set(job.id, job);
		} catch {
			// a half-written file is skipped
		}
	}
	return [...byId.values()];
}

/** The first and the last number in the "Found N open SonarQube issue(s)" lines. */
function sonarCounts(logLines: string[]): { first?: number; last?: number } {
	const counts: number[] = [];
	for (const line of logLines) {
		const at = line.indexOf("Found ");
		if (at === -1 || !line.includes(" open SonarQube issue")) continue;
		const n = Number.parseInt(line.slice(at + "Found ".length), 10);
		if (Number.isFinite(n)) counts.push(n);
	}
	return { first: counts[0], last: counts.at(-1) };
}

/** How many SonarQube issues the night left to a person (needs-person.json). */
function countNeedsPerson(nightDir: string): number {
	try {
		const list = JSON.parse(readFileSync(`${nightDir}/needs-person.json`, "utf8"));
		return Array.isArray(list) ? list.length : 0;
	} catch {
		return 0;
	}
}

/** "8h 36m" from milliseconds. */
export function formatDuration(ms: number): string {
	const minutes = Math.max(0, Math.round(ms / 60000));
	return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

/** "December 20" from an ISO time. */
function dayText(iso: string): string {
	const month = MONTHS[Number(iso.slice(5, 7)) - 1];
	return month ? `${month} ${Number(iso.slice(8, 10))}` : iso;
}

/** A job title without the "Fix SonarQube TYPE (SEV): " part. */
function shortTitle(title: string): string {
	const at = title.indexOf("): ");
	return title.startsWith("Fix SonarQube ") && at !== -1 ? title.slice(at + 3) : title;
}

/** Main's quality gate at the end of the night, from the saved evidence only. */
function mainGateFacts(nightDir: string): Brief["mainGate"] {
	const r = readGateResult(nightDir, "end");
	return r ? { verdict: r.verdict, newCode: statusWord(r.newCode), overall: statusWord(r.overall), sha: r.mainSha.slice(0, 7) } : undefined;
}

/** Build the Brief from the night folder, the night log lines, the PRs the Reviewer merged and the morning issue link. */
export function buildBrief(nightDir: string, logLines: string[], reviewerMerged: number[], issueUrl?: string, nowMs = Date.now()): Brief {
	const repo = process.env.TARGET_REPO ?? "";
	const jobs = readJobs(nightDir);
	const starts = readStarts(nightDir);
	const firstAt = starts[0]?.at ?? "";
	const nightLines = logLines.filter((l) => l >= firstAt);
	const sonar = sonarCounts(nightLines);
	const logRuns = testRunsInLog(nightLines);
	const isMerged = (j: BriefJob) => j.status === "merged" || (j.prNumber !== undefined && reviewerMerged.includes(j.prNumber));
	const runs = jobs.flatMap((j) => j.testResultsData ?? j.testResults ?? []);
	const waiting = jobs
		.filter((j) => (j.status === "ready-for-review" || j.status === "waits-for-gate") && !isMerged(j) && j.prNumber !== undefined)
		.map((j): Brief["waiting"][number] => ({ pr: j.prNumber ?? 0, risk: j.riskScore ?? 0, title: shortTitle(j.title), reason: j.status === "waits-for-gate" ? "gate" : "person" }))
		.sort((a, b) => b.reason.localeCompare(a.reason) || a.pr - b.pr);
	const sonarKey = process.env.SONAR_PROJECT_KEY;
	const stops = restarts(nightDir, starts, nightLines);
	return {
		repo,
		night: basename(nightDir),
		date: firstAt ? dayText(firstAt) : dayText(new Date(nowMs).toISOString()),
		duration: formatDuration(nowMs - (starts[0]?.ms ?? nowMs)),
		starts: Math.max(1, starts.length),
		jobs: jobs.length,
		verified: jobs.filter((j) => verifiedByEvidence(j.evidence)).length,
		merged: jobs.filter(isMerged).length,
		prs: jobs.filter((j) => j.prNumber !== undefined).length,
		testsPassed: logRuns.run > 0 ? logRuns.passed : runs.filter((r) => r.passed).length,
		testsRun: logRuns.run > 0 ? logRuns.run : runs.length,
		issuesStart: sonar.first,
		issuesEnd: sonar.last,
		gaveUp: jobs.filter((j) => j.status === "gave-up").length,
		needsPerson: countNeedsPerson(nightDir),
		waiting,
		morning: toIsoWithTz(new Date(nowMs)),
		mergedPackages: jobs.filter((j) => isMerged(j) && j.id.startsWith("pkg-")).length,
		mergedSonar: jobs.filter((j) => isMerged(j) && j.id.startsWith("sonar-")).length,
		gatePassed: jobs.filter((j) => j.prNumber !== undefined && j.evidence?.sonar === "PASS").length,
		skipReasons: jobs.filter((j) => j.status === "gave-up").map((j) => j.gaveUpReason ?? ""),
		restarts: stops,
		receipts: receiptFacts(nightDir),
		approvals: approvalFacts(nightDir),
		longest: starts.length > 0 ? formatDuration(longestStretchMs(starts, stops, nowMs)) : undefined,
		mainGate: mainGateFacts(nightDir),
		omega: omegaFacts(nightDir),
		safety: safetyFacts(nightDir), learned: learnedFacts(nightDir),
		name: process.env.MAIL_NAME ?? "",
		links: {
			brief: issueUrl,
			prs: `https://github.com/${repo}/pulls`,
			sonar: sonarKey ? `https://sonarcloud.io/summary/overall?id=${encodeURIComponent(sonarKey)}` : undefined,
			logs: "https://github.com/vitatAkhil/nighttrace/tree/main/runs",
		},
	};
}

/** Verified fixes as a whole percent of the jobs tried. */
export function percent(b: Brief): number {
	return b.jobs > 0 ? Math.round((100 * b.verified) / b.jobs) : 0;
}

/** "32→26", or "32" when only one count exists, or "n/a". */
export function sonarText(b: Brief): string {
	if (b.issuesStart === undefined) return "n/a";
	return b.issuesEnd === undefined || b.issuesEnd === b.issuesStart ? String(b.issuesStart) : `${b.issuesStart}→${b.issuesEnd}`;
}

/** What needs a person this morning: the first waiting PR, then the other counts. */
export function actions(b: Brief): { main: string; detail: string; more: string; prUrl?: string } {
	const first = b.waiting[0];
	const others: string[] = [];
	if (b.waiting.length > 1) others.push(`${b.waiting.length - 1} more PR(s) wait`);
	if (b.gaveUp > 0) others.push(`${b.gaveUp} job(s) gave up`);
	if (b.needsPerson > 0) others.push(`${b.needsPerson} SonarQube issue(s) need a person`);
	const more = others.join(" · ");
	if (!first) return { main: others.length > 0 ? "No PR waits for your review." : "Nothing needs you this morning.", detail: "", more };
	const prUrl = `https://github.com/${b.repo}/pull/${first.pr}`;
	if (first.reason === "gate") return { main: `PR #${first.pr} waits for SonarQube's quality gate: it has not passed yet.`, detail: first.title, more, prUrl };
	const why = first.risk > 40 ? `risk ${first.risk} is over the auto-merge limit of 40` : "it needs a person's review";
	return { main: `PR #${first.pr} waits for your review: ${why}.`, detail: first.title, more, prUrl };
}

/** The links of the footer, in order. */
export function footerLinks(b: Brief): { text: string; url: string }[] {
	const links = [{ text: "Full Morning Brief", url: b.links.brief ?? "" }, { text: "GitHub PRs", url: b.links.prs }, { text: "SonarQube", url: b.links.sonar ?? "" }, { text: "Execution logs", url: b.links.logs }];
	return links.filter((l) => l.url !== "");
}