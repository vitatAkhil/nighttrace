/**
 * A guard of the job's guard step: Tirion's own secrets scan over the files a fix changed.
 *
 * Before a fix is pushed, NightTrace runs "tirion secrets scan" on the changed files of the job branch. A file in
 * which Tirion finds something that looks like a key or a token stops the job in the guard step, so the fix is
 * never pushed and never becomes a pull request. Tirion reports the place only, never the value, and so does NightTrace.
 *
 * The scan is one more check, not the only one: when Tirion is not there, the scan cannot run or its answer cannot
 * be read, the job goes on and the other guards, the hidden logins and the Reviewer stay in place.
 * NIGHT_SECRET_SCAN=off leaves the scan out.
 */
import { runCommand, type RunResult } from "./run.js";
import { findTirion } from "./tools.js";

/** Runs a program in a folder. The night passes runCommand; a test passes its own. */
export type ScanRun = (prog: string, args: string[], opts: { cwd: string; timeout: number }) => Promise<RunResult>;

const LINE_BREAK = String.fromCharCode(10);
const TAB = String.fromCharCode(9);
const SCAN_TIMEOUT_MS = 120000;

/** On unless NIGHT_SECRET_SCAN is off. */
export function secretScanOn(setting: string | undefined = process.env.NIGHT_SECRET_SCAN): boolean {
	return (setting ?? "on").trim().toLowerCase() !== "off";
}

/** The files a fix added or changed, from "git diff --name-status". A deleted file has nothing to scan. */
export function changedPaths(nameStatus: string): string[] {
	const paths: string[] = [];
	for (const line of nameStatus.split(LINE_BREAK)) {
		const parts = line.split(TAB);
		if (parts.length < 2 || parts[0].startsWith("D")) continue;
		paths.push(parts[parts.length - 1]);
	}
	return paths;
}

/** The arguments of the scan: this folder, one JSON answer, only the changed files. */
export function scanArgs(paths: string[]): string[] {
	return ["secrets", "scan", ".", "--json", "--no-progress", ...paths.flatMap((path) => ["--include", path])];
}

/** The places Tirion found, as "file line N". An empty list for a clean scan or an answer that cannot be read. */
export function scanFindings(stdout: string): string[] {
	try {
		const data = (JSON.parse(stdout) as { data?: { outcome?: string; findings?: { path?: string; line?: number }[] } }).data;
		if (data?.outcome !== "findings") return [];
		return (data.findings ?? []).map((finding) => `${finding.path ?? "a file"} line ${finding.line ?? "?"}`);
	} catch {
		return [];
	}
}

/**
 * The guard's reason when a changed file holds something that looks like a secret, or undefined.
 * nameStatus is the output of "git diff --name-status" for the job branch.
 */
export async function secretFinding(target: string, nameStatus: string, run: ScanRun = runCommand, tirion: string | undefined = findTirion()): Promise<string | undefined> {
	const paths = changedPaths(nameStatus);
	if (!secretScanOn() || !tirion || paths.length === 0) return undefined;
	const result = await run(tirion, scanArgs(paths), { cwd: target, timeout: SCAN_TIMEOUT_MS });
	const found = scanFindings(result.stdout);
	if (found.length === 0) return undefined;
	return `guard: Tirion's secrets scan found what looks like a secret in ${found.slice(0, 3).join(", ")}`;
}
