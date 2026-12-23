/**
 * The Morning Brief as short lines. The same lines go into the email, its plain-text part and Slack,
 * so every channel says the same thing. Also the subject, the inbox preview text and the links.
 */
import { clockText, nightLabel, shortDay, skipSummary, stepText, type OmegaFacts, type Restart } from "./brief-facts.js";
import type { Brief } from "./brief.js";
import { safetyLines } from "./brief-safety.js";
import { learnedLines } from "./brief-learned.js";

/** One part of a line: bold or plain text. */
export interface LinePart {
	text: string;
	bold?: boolean;
}

/** One line: its parts, a grey note, a tone (plain, good in green, warn in orange) and a link. */
export interface BriefLine {
	parts: LinePart[];
	note?: string;
	tone: "plain" | "good" | "warn";
	link?: { text: string; url: string };
}

/** "1 fix" or "12 fixes". */
export function plural(n: number, one: string, many: string): string {
	return `${n} ${n === 1 ? one : many}`;
}

/** "140 → 133", "140" when the count did not change, or "" when there is no count. */
export function sonarArrow(b: Brief): string {
	if (b.issuesStart === undefined) return "";
	return b.issuesEnd === undefined || b.issuesEnd === b.issuesStart ? String(b.issuesStart) : `${b.issuesStart} → ${b.issuesEnd}`;
}

/** "Hi Akhil, Good Morning", or "Good Morning" without a name. */
export function greeting(b: Brief): string {
	return b.name ? `Hi ${b.name}, Good Morning` : "Good Morning";
}

/** The kinds of the merged fixes: "5 package updates, 7 SonarQube fixes". */
function mergedKinds(b: Brief): string {
	const other = b.merged - b.mergedPackages - b.mergedSonar;
	const kinds = [
		b.mergedPackages > 0 ? plural(b.mergedPackages, "package update", "package updates") : "",
		b.mergedSonar > 0 ? plural(b.mergedSonar, "SonarQube fix", "SonarQube fixes") : "",
		other > 0 ? plural(other, "other fix", "other fixes") : "",
	];
	return kinds.filter(Boolean).join(", ");
}

/** "11:38 PM: the process stopped. Picked up again 31 seconds later at step 2 of 6 (fix)". */
function restartLine(r: Restart): BriefLine {
	const head = `${clockText(r.stoppedAt)}: the process stopped. Picked up again ${plural(r.seconds, "second", "seconds")} later`;
	const parts: LinePart[] = r.step ? [{ text: `${head} at ` }, { text: stepText(r.step), bold: true }] : [{ text: `${head}, with finished jobs skipped` }];
	return { parts, tone: "plain" };
}

/** The gate line: green when the gate passed on every PR. */
function gateLine(b: Brief): BriefLine {
	const all = b.gatePassed === b.prs;
	const where = all ? `all ${plural(b.prs, "PR", "PRs")}` : `${b.gatePassed} of ${plural(b.prs, "PR", "PRs")}`;
	return { parts: [{ text: `SonarQube quality gate: Passed on ${where}` }], tone: all ? "good" : "warn" };
}

/** Main's quality gate at the end of the night: green only for SUCCESS. */
function mainGateLine(g: NonNullable<Brief["mainGate"]>): BriefLine {
	return {
		parts: [{ text: "Quality gate on main: " }, { text: g.verdict, bold: true }],
		note: `(new code ${g.newCode}, overall check ${g.overall}, commit ${g.sha || "unknown"})`,
		tone: g.verdict === "SUCCESS" ? "good" : "warn",
	};
}

/** What the open pull requests wait for: "1 pull request to approve, 2 pull requests wait for SonarQube's gate". */
function waitsFor(b: Brief): string {
	const gate = b.waiting.filter((w) => w.reason === "gate").length;
	const person = b.waiting.length - gate;
	const parts = [
		person > 0 ? `${plural(person, "pull request", "pull requests")} to approve` : "",
		gate > 0 ? `${plural(gate, "pull request waits", "pull requests wait")} for SonarQube's gate` : "",
	];
	return parts.filter(Boolean).join(", ");
}

/** The "Needs you" line, with a link to the PR when one waits. */
function needsLine(b: Brief): BriefLine {
	const n = b.waiting.length;
	if (n === 0) return { parts: [{ text: "Needs you: nothing this morning" }], tone: "plain" };
	const first = b.waiting[0];
	const link = n === 1 ? { text: `PR #${first.pr}`, url: `https://github.com/${b.repo}/pull/${first.pr}` } : { text: "Open PRs", url: b.links.prs };
	return { parts: [{ text: `Needs you: ${waitsFor(b)}` }], tone: "warn", link };
}

/** "Proof receipts: 14 receipts saved by Omega (12 passed, 1 warning, 1 failed)". */
function receiptsLine(r: NonNullable<Brief["receipts"]>): BriefLine {
	return { parts: [{ text: "Proof receipts: " }, { text: plural(r.total, "receipt", "receipts"), bold: true }, { text: " saved by Omega" }], note: `(${r.passed} passed, ${r.warning} warning, ${r.failed} failed)`, tone: "plain" };
}

/** "Approvals held by Omega: 2 waiting, 1 approved, 0 declined", and how many answers resumed the waiting run. */
function approvalsLine(a: NonNullable<Brief["approvals"]>): BriefLine {
	const note = a.resumed > 0 ? `(${plural(a.resumed, "answer", "answers")} resumed the waiting run from its checkpoint)` : undefined;
	return { parts: [{ text: "Approvals held by Omega: " }, { text: `${a.waiting} waiting, ${a.approved} approved, ${a.declined} declined`, bold: true }], note, tone: "plain" };
}

/** "Ran 8h 00m in total (2 stops; longest stretch without a stop: 7h 03m)". */
function timeLine(b: Brief): BriefLine {
	const stops = b.restarts.length;
	const longest = b.longest ? `; longest stretch without a stop: ${b.longest}` : "";
	const note = stops === 0 ? "(without a stop)" : `(${plural(stops, "stop", "stops")}${longest})`;
	return { parts: [{ text: "Ran " }, { text: b.duration, bold: true }, { text: " in total" }], note, tone: "plain" };
}

/**
 * All lines of the brief, the most important first: what was merged, what waits for a person and what was refused,
 * the proof receipts, how the night recovered, the SonarQube gate, and the run time.
 */
export function briefLines(b: Brief): BriefLine[] {
	const lines: BriefLine[] = [];
	const kinds = mergedKinds(b);
	lines.push({ parts: [{ text: `${plural(b.merged, "pull request", "pull requests")} merged`, bold: true }], note: kinds ? `(${kinds})` : undefined, tone: "plain" });
	lines.push(needsLine(b));
	if (b.gaveUp > 0) lines.push({ parts: [{ text: `${plural(b.gaveUp, "job", "jobs")} skipped safely`, bold: true }], note: `(${skipSummary(b.skipReasons)})`, tone: "plain" });
	if (b.needsPerson > 0) lines.push({ parts: [{ text: plural(b.needsPerson, "SonarQube issue", "SonarQube issues"), bold: true }, { text: " left for a person to decide" }], tone: "plain" });
	if (b.receipts) lines.push(receiptsLine(b.receipts));
	lines.push(...b.restarts.map(restartLine));
	if (b.approvals) lines.push(approvalsLine(b.approvals));
	if (b.omega && b.omega.workflows > 0) lines.push(omegaLine(b.omega));
	lines.push(...safetyLines(b.safety), ...learnedLines(b.learned));
	if (b.prs > 0) lines.push(gateLine(b));
	if (b.mainGate) lines.push(mainGateLine(b.mainGate));
	const sonar = sonarArrow(b);
	if (sonar) lines.push({ parts: [{ text: "SonarQube issues: " }, { text: sonar, bold: true }], tone: "plain" });
	if (b.testsRun > 0) lines.push({ parts: [{ text: `${b.testsPassed} of ${b.testsRun}`, bold: true }, { text: " test runs passed" }], tone: "plain" });
	lines.push(timeLine(b));
	return lines;
}

/** The email subject: "NightTrace: 12 fixes merged on winston, nothing needs you". */
export function briefSubject(b: Brief): string {
	const repoName = b.repo.slice(b.repo.lastIndexOf("/") + 1) || b.repo;
	const n = b.waiting.length;
	const needs = n === 0 ? "nothing needs you" : `${plural(n, "PR needs", "PRs need")} you`;
	return `NightTrace: ${plural(b.merged, "fix", "fixes")} merged on ${repoName}, ${needs}`;
}

/** The inbox preview text: "12 merged · Sonar 140 → 133 · gate passed · restarted 2× safely". */
export function preheader(b: Brief): string {
	const sonar = sonarArrow(b);
	const parts = [`${b.merged} merged`, sonar ? `Sonar ${sonar}` : "", b.prs > 0 && b.gatePassed === b.prs ? "gate passed" : "", b.restarts.length > 0 ? `restarted ${b.restarts.length}× safely` : ""];
	return parts.filter(Boolean).join(" · ");
}

/** The buttons of the email, in order, with their icon names. */
export function emailLinks(b: Brief): { text: string; url: string; icon: string }[] {
	const report = b.links.brief ?? `https://github.com/vitatAkhil/nighttrace/blob/main/runs/${b.night}/morning-report.md`;
	const links = [
		{ text: "View Full Report", url: report, icon: "report" },
		{ text: "GitHub PRs", url: `${b.links.prs}?q=is%3Apr`, icon: "pr" },
		{ text: "SonarQube", url: b.links.sonar ?? "", icon: "sonar" },
		{ text: "Execution Logs", url: b.links.logs, icon: "logs" },
	];
	return links.filter((l) => l.url !== "");
}

/** The plain-text part of the email: the same lines, for mail apps that do not show HTML. */
export function briefText(b: Brief): string {
	const lines = briefLines(b).map((l) => {
		const text = l.parts.map((p) => p.text).join("") + (l.note ? ` ${l.note}` : "");
		return `- ${text}${l.link ? ` (${l.link.text}: ${l.link.url})` : ""}`;
	});
	return [
		"NightTrace Morning Brief",
		`${shortDay(b.morning)} · ${nightLabel(b.night)} · ${b.repo} · ${b.duration}`,
		"",
		greeting(b),
		"Here is what happened while you were asleep:",
		"",
		...lines,
		"",
		...emailLinks(b).map((l) => `${l.text}: ${l.url}`),
		"",
		"Written by NightTrace from saved job state, not by a model.",
		"",
	].join("\n");
}

/** "Omega ran the night: 19 workflows, 101 steps, 116 checkpoints saved (67 tool runs, 132 journal entries)": Omega's own record. */
function omegaLine(o: OmegaFacts): BriefLine {
	return {
		parts: [
			{ text: "Omega ran the night: " },
			{ text: `${plural(o.workflows, "workflow", "workflows")}, ${plural(o.steps, "step", "steps")}`, bold: true },
			{ text: `, ${plural(o.checkpoints, "checkpoint", "checkpoints")} saved` },
		],
		note: `(${plural(o.tools, "tool run", "tool runs")}, ${plural(o.journal, "journal entry", "journal entries")})`,
		tone: "plain",
	};
}
