/**
 * The main-branch guard. By default a pull request merges on its own SonarQube gate, whatever main's gate says.
 * With NIGHT_MAIN_GATE=hold NightTrace merges only while main's quality gate is green on main's latest commit.
 *
 * Each PR passes its own gate, but several PRs together can still turn main red (night 1 on express:
 * three small fixes in one duplicated test file). So with the hold on, before every merge NightTrace reads main's gate for
 * main's latest commit. When the gate is red, or SonarQube has not analysed that commit yet, the PR waits
 * for a person. Every snapshot it reads is kept as runs/<night>/gate-main-<commit>.json.
 *
 * The hold is off by default. On a fork whose main was red before the night (mathjs, night 6) it held all 22
 * tested fixes, and a project with a red main got no help at all. A team that wants it sets NIGHT_MAIN_GATE=hold.
 *
 * It also keeps main's gate at the start and at the end of each night (gate-start.json, gate-end.json and
 * their -result.json files). The morning report and the Morning Brief show only this saved evidence.
 */
import { existsSync } from "node:fs";
import { appendLog } from "./log.js";
import { conditionText, gateVerdict, readGateEvidence, saveSnapshot } from "./quality-gate.js";
import type { GateStatus, QualityGateSnapshot, Verdict } from "./quality-gate.js";
import { runCommand } from "./run.js";
import { readState, writeState } from "./state.js";
import { findGh } from "./tools.js";

/** Main's latest commit on GitHub (the default branch), or "" when GitHub cannot be asked. */
export async function mainHeadSha(repo: string): Promise<string> {
	const gh = findGh();
	if (!gh || !repo) return "";
	const result = await runCommand(gh, ["api", `repos/${repo}/commits/HEAD`, "-q", ".sha"], { timeout: 30_000 });
	const sha = result.stdout.trim();
	return result.exitCode === 0 && /^[0-9a-f]{40}$/.test(sha) ? sha : "";
}

/** The guard's mode: "hold" (never merge while main's gate is red) only when the setting says so; otherwise "pr", the pull request's own gate decides. */
export function mainGateMode(value: string | undefined = process.env.NIGHT_MAIN_GATE): "hold" | "pr" {
	return (value ?? "").trim().toLowerCase() === "hold" ? "hold" : "pr";
}

/** Why NightTrace must not merge now, or undefined when main's gate is green on main's latest commit (why: the reason no snapshot was read). */
export function holdReason(snapshot: QualityGateSnapshot | undefined, mainSha: string, why = ""): string | undefined {
	if (!mainSha) return "GitHub did not give main's latest commit";
	const notYet = `SonarQube has not analysed main's latest commit ${mainSha.slice(0, 7)} yet`;
	if (!snapshot) return why ? `${notYet} (${why})` : notYet;
	if (snapshot.analysedSha !== mainSha) return notYet;
	if (snapshot.newCode.status !== "OK") {
		const failed = snapshot.newCode.conditions.filter((c) => c.status === "ERROR").map(conditionText);
		return `main's quality gate is red on ${mainSha.slice(0, 7)}: ${failed.join("; ") || "the gate did not pass"}`;
	}
	return undefined;
}

/** Main's latest commit and SonarQube's snapshot of main, waiting up to waitMs until SonarQube has analysed that commit. */
export async function readMainSnapshot(
	projectKey: string,
	fetchFn: typeof fetch,
	waitMs: number,
	pollMs: number,
): Promise<{ mainSha: string; snapshot?: QualityGateSnapshot; reason: string }> {
	const mainSha = await mainHeadSha(process.env.TARGET_REPO ?? "");
	const end = Date.now() + waitMs;
	let reading = await readGateEvidence(projectKey, "", fetchFn);
	while (mainSha && reading.snapshot?.analysedSha !== mainSha && Date.now() < end) {
		await new Promise((resolve) => setTimeout(resolve, pollMs));
		reading = await readGateEvidence(projectKey, "", fetchFn);
	}
	return { mainSha, snapshot: reading.snapshot, reason: reading.reason };
}

/**
 * Before a merge: wait (up to waitMs) until SonarQube has analysed main's latest commit, keep that snapshot,
 * and return why NightTrace must not merge, or undefined when it may.
 */
export async function mainGateHold(
	nightDir: string,
	fetchFn: typeof fetch = fetch,
	waitMs = Number(process.env.NIGHTTRACE_MAIN_GATE_WAIT_MS ?? "600000"),
	pollMs = Number(process.env.NIGHTTRACE_GATE_POLL_MS ?? "30000"),
): Promise<string | undefined> {
	const projectKey = process.env.SONAR_PROJECT_KEY ?? "";
	if (!projectKey || mainGateMode() !== "hold") return undefined;
	const { mainSha, snapshot, reason: why } = await readMainSnapshot(projectKey, fetchFn, waitMs, pollMs);
	if (snapshot) saveSnapshot(nightDir, `main-${snapshot.analysedSha.slice(0, 7)}`, snapshot);
	const reason = holdReason(snapshot, mainSha, why);
	await appendLog("NightTrace", reason ? `merge held: ${reason}` : `main's quality gate is green on ${mainSha.slice(0, 7)}: merging is allowed`);
	return reason;
}

/** "Passed", "Failed" or "not verified" for a gate status. */
export function statusWord(status: string): string {
	if (status === "OK") return "Passed";
	return status === "ERROR" ? "Failed" : "not verified";
}

/** The result kept for one end of the night: runs/<night>/gate-<name>-result.json. */
export interface GateResultFile {
	verdict: Verdict;
	reason: string;
	/** Main's latest commit when NightTrace looked. */
	mainSha: string;
	/** The SonarQube analysis of that commit, or "" when there was none. */
	analysisId: string;
	/** SonarQube's quality gate (new code); UNKNOWN when it gave no pass or fail, or that commit was not analysed. */
	newCode: GateStatus;
	/** NightTrace's overall check (the same limits on the whole code); UNKNOWN when a measurement is missing, or that commit was not analysed. */
	overall: GateStatus;
	at: string;
}

/** The saved result for the start or the end of a night, or undefined. */
export function readGateResult(nightDir: string, name: "start" | "end"): GateResultFile | undefined {
	return readState<GateResultFile>(`${nightDir}/gate-${name}-result.json`);
}

/**
 * The night's evidence for main, at the start and at the end of the night: SonarQube's snapshot
 * (gate-<name>.json) and the result for main's latest commit (gate-<name>-result.json). SUCCESS only when
 * new code and overall code both passed on exactly that commit. The start is kept once, so a restart
 * does not replace it. NightTrace waits up to waitMs for SonarQube to analyse main's latest commit.
 */
export async function saveMainEvidence(
	nightDir: string,
	name: "start" | "end",
	fetchFn: typeof fetch = fetch,
	waitMs = Number(process.env.NIGHTTRACE_MAIN_GATE_WAIT_MS ?? "600000"),
	pollMs = Number(process.env.NIGHTTRACE_GATE_POLL_MS ?? "30000"),
): Promise<GateResultFile | undefined> {
	const projectKey = process.env.SONAR_PROJECT_KEY ?? "";
	if (!projectKey) return undefined;
	if (name === "start" && existsSync(`${nightDir}/gate-start-result.json`)) return readGateResult(nightDir, "start");
	const { mainSha, snapshot, reason: why } = await readMainSnapshot(projectKey, fetchFn, waitMs, pollMs);
	if (snapshot) saveSnapshot(nightDir, name, snapshot);
	const { verdict, reason } = gateVerdict(snapshot, mainSha, why);
	const exact = snapshot?.analysedSha === mainSha ? snapshot : undefined;
	const result: GateResultFile = {
		verdict,
		reason,
		mainSha,
		analysisId: exact?.analysisId ?? "",
		newCode: exact?.newCode.status ?? "UNKNOWN",
		overall: exact?.overall.status ?? "UNKNOWN",
		at: new Date().toISOString(),
	};
	writeState(`${nightDir}/gate-${name}-result.json`, result);
	await appendLog("NightTrace", `quality gate on main at the ${name} of the night: ${verdict} (${reason})`);
	return result;
}

/** The "Quality gate on main" section of the morning report, from the saved evidence only. */
export function gateEvidenceLines(nightDir: string): string[] {
	const results: [string, GateResultFile | undefined][] = [["Start", readGateResult(nightDir, "start")], ["End", readGateResult(nightDir, "end")]];
	if (!results.some(([, r]) => r)) return [];
	const lines = ["## Quality gate on main", ""];
	for (const [label, r] of results) {
		if (!r) continue;
		lines.push(`- ${label} of the night: **${r.verdict}** on commit ${r.mainSha.slice(0, 7) || "(unknown)"}, SonarQube analysis ${r.analysisId || "(none for that commit)"}`);
		lines.push(`- ${label}, new code (SonarQube quality gate): ${statusWord(r.newCode)}`);
		lines.push(`- ${label}, overall code (NightTrace overall check: the same limits on the whole code): ${statusWord(r.overall)}`);
		if (r.verdict !== "SUCCESS") lines.push(`- ${label}, why: ${r.reason}`);
	}
	lines.push("");
	return lines;
}
