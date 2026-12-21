/**
 * The main-branch guard: NightTrace merges only while main's quality gate is green on main's latest commit.
 *
 * Each PR passes its own gate, but several PRs together can still turn main red (night 1 on express:
 * three small fixes in one duplicated test file). So before every merge NightTrace reads main's gate for
 * main's latest commit. When the gate is red, or SonarQube has not analysed that commit yet, the PR waits
 * for a person. Every snapshot it reads is kept as runs/<night>/gate-main-<commit>.json.
 *
 * The guard is on whenever SONAR_PROJECT_KEY is set; NIGHT_MAIN_GATE=off turns it off.
 */
import { appendLog } from "./log.js";
import { conditionText, readGateSnapshot, saveSnapshot } from "./quality-gate.js";
import type { QualityGateSnapshot } from "./quality-gate.js";
import { runCommand } from "./run.js";
import { findGh } from "./tools.js";

/** Main's latest commit on GitHub (the default branch), or "" when GitHub cannot be asked. */
export async function mainHeadSha(repo: string): Promise<string> {
	const gh = findGh();
	if (!gh || !repo) return "";
	const result = await runCommand(gh, ["api", `repos/${repo}/commits/HEAD`, "-q", ".sha"], { timeout: 30_000 });
	const sha = result.stdout.trim();
	return result.exitCode === 0 && /^[0-9a-f]{40}$/.test(sha) ? sha : "";
}

/** Why NightTrace must not merge now, or undefined when main's gate is green on main's latest commit. */
export function holdReason(snapshot: QualityGateSnapshot | undefined, mainSha: string): string | undefined {
	if (!mainSha) return "GitHub did not give main's latest commit";
	if (snapshot?.analysedSha !== mainSha) return `SonarQube has not analysed main's latest commit ${mainSha.slice(0, 7)} yet`;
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
): Promise<{ mainSha: string; snapshot?: QualityGateSnapshot }> {
	const mainSha = await mainHeadSha(process.env.TARGET_REPO ?? "");
	const end = Date.now() + waitMs;
	let snapshot = await readGateSnapshot(projectKey, "", fetchFn);
	while (mainSha && snapshot?.analysedSha !== mainSha && Date.now() < end) {
		await new Promise((resolve) => setTimeout(resolve, pollMs));
		snapshot = await readGateSnapshot(projectKey, "", fetchFn);
	}
	return { mainSha, snapshot };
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
	if (!projectKey || process.env.NIGHT_MAIN_GATE === "off") return undefined;
	const { mainSha, snapshot } = await readMainSnapshot(projectKey, fetchFn, waitMs, pollMs);
	if (snapshot) saveSnapshot(nightDir, `main-${snapshot.analysedSha.slice(0, 7)}`, snapshot);
	const reason = holdReason(snapshot, mainSha);
	await appendLog("NightTrace", reason ? `merge held: ${reason}` : `main's quality gate is green on ${mainSha.slice(0, 7)}: merging is allowed`);
	return reason;
}