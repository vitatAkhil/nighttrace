/**
 * Morning extras for the report.
 * - safetyLines: the bad PRs the Reviewer's safety checks closed tonight
 * - postMorningIssue: opens the morning report as a GitHub issue on the fork,
 *   only with NIGHT_REPORT_ISSUE=on, only on a fork in ALLOWED_FORKS, and once per night;
 *   a fork with Issues turned off is skipped with a calm log line
 */
import { existsSync, readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { basename } from "node:path";
import { ALLOWED_FORKS, findGh } from "./tools.js";
import { runCommand } from "./run.js";
import { appendLog } from "./log.js";

/** The Reviewer's safety checks: words for the report, and the text its close reason contains. */
export const SAFETY_CHECKS: { label: string; match: string }[] = [
	{ label: "only added comments or changed nothing", match: "only adds comments or changes nothing" },
	{ label: "moved a package to an older version", match: " down from " },
	{ label: "failed the SonarQube quality gate", match: "quality gate failed" },
	{ label: "added a fake assertion that only hides the SonarQube issue", match: "only hides the SonarQube issue" },
];

/** Report lines for the PRs the safety checks closed tonight; no lines when there are none. */
export function safetyLines(decisions: Map<number, { action: string; reason: string }>): string[] {
	const counts = SAFETY_CHECKS.map(() => 0);
	for (const d of decisions.values()) {
		if (d.action !== "close") continue;
		const i = SAFETY_CHECKS.findIndex((c) => d.reason.includes(c.match));
		if (i !== -1) counts[i]++;
	}
	const total = counts.reduce((a, b) => a + b, 0);
	if (total === 0) return [];
	const lines = ["## Safety checks", "", `The Reviewer closed ${total} PR(s) that should not be merged:`];
	for (const [i, check] of SAFETY_CHECKS.entries()) {
		if (counts[i] > 0) lines.push(`- ${counts[i]} ${check.label}`);
	}
	lines.push("", "The comment and version checks were added after night 1, and the fake-assertion check after night 2, when PRs like these were merged.", "");
	return lines;
}

/** The issue title for a night's morning report. */
export function issueTitle(nightName: string, day: string): string {
	return `NightTrace morning report: ${nightName} (${day})`;
}

/** GitHub allows 65536 characters in an issue body; stay well under it. */
export const MAX_ISSUE_BODY = 60000;

/** The issue body: the Markdown report without its first heading, cut to fit, with a short footer. */
export function issueBody(md: string, nightName: string): string {
	const newline = md.indexOf("\n");
	let body = md.startsWith("# ") && newline !== -1 ? md.slice(newline + 1).trimStart() : md;
	const footer = `\n\n---\nWritten by NightTrace at the end of ${nightName}. The numbers come from saved job state, not from a model. Full report: runs/${nightName}/morning-report.md`;
	const cutNote = "\n\n(cut to fit a GitHub issue)";
	if (body.length + footer.length > MAX_ISSUE_BODY) {
		body = body.slice(0, MAX_ISSUE_BODY - footer.length - cutNote.length) + cutNote;
	}
	return body + footer;
}

/** What postMorningIssue did. */
export interface MorningIssue {
	posted: boolean;
	url?: string;
	reason?: string;
}

/** Open the morning report as a GitHub issue on the target fork. Never throws. */
export async function postMorningIssue(nightDir: string, md: string): Promise<MorningIssue> {
	if (process.env.NIGHT_REPORT_ISSUE !== "on") return { posted: false, reason: "NIGHT_REPORT_ISSUE is not on" };
	const repo = process.env.TARGET_REPO ?? "";
	if (!ALLOWED_FORKS.includes(repo)) return { posted: false, reason: `${repo || "no TARGET_REPO"} is not an allowed fork` };

	// A restarted night must not open a second issue
	const donePath = `${nightDir}/morning-issue.json`;
	if (existsSync(donePath)) {
		try {
			return { posted: false, url: JSON.parse(readFileSync(donePath, "utf8")).url, reason: "already opened" };
		} catch {
			return { posted: false, reason: "already opened" };
		}
	}

	const gh = findGh();
	if (!gh) return { posted: false, reason: "gh was not found" };
	const nightName = basename(nightDir);
	const bodyPath = `${nightDir}/morning-issue.md`;
	try {
		await writeFile(bodyPath, issueBody(md, nightName));
		const day = new Date().toISOString().slice(0, 10);
		const args = ["issue", "create", "--repo", repo, "--title", issueTitle(nightName, day), "--body-file", bodyPath];
		const result = await runCommand(gh, args, { timeout: 60_000 });
		if (result.exitCode !== 0) {
			// Issues turned off on the fork is a setting, not a failure: say so calmly; the report stays in the runs folder
			if (result.stderr.includes("has disabled issues")) {
				await appendLog("Reporter", `Issues are turned off on ${repo}, so the morning report stays in the runs folder (${nightName}/morning-report.md)`);
				return { posted: false, reason: `Issues are turned off on ${repo}` };
			}
			const reason = `gh issue create failed: ${result.stderr.trim().slice(0, 200)}`;
			await appendLog("Reporter", `Could not open the morning issue: ${reason}`);
			return { posted: false, reason };
		}
		const url = result.stdout.trim().split("\n").pop() ?? "";
		await writeFile(donePath, JSON.stringify({ url }, null, 2));
		await appendLog("Reporter", `Opened the morning report as an issue: ${url}`);
		return { posted: true, url };
	} catch (e) {
		return { posted: false, reason: `could not open the morning issue: ${(e as Error).message}` };
	}
}