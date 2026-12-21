/**
 * Programs that a stopped night leaves running.
 *
 * Omega starts Tirion in its own session, and Tirion starts each command in its own session too. So when the
 * night process stops (a closed terminal, Ctrl+C, kill, or SIGKILL), Tirion can go on changing the job's branch
 * without it, and the command Tirion was running goes on until it ends. A restarted night would then run a
 * second Tirion on the same branch.
 *
 * To find them, the night puts NIGHTTRACE_RUNS=<runs folder> into its environment at start, and every program
 * it starts (git, npm, gh, Tirion, and the commands Tirion runs) gets it too. Tirion hides its own environment,
 * so a Tirion is also found by its command line, which names a file in the runs folder.
 * - A night that starts stops what the stopped night left running, before it does any work.
 * - A night that gets SIGHUP, SIGINT or SIGTERM stops its programs itself, then exits.
 */
import { appendFileSync, readdirSync, readFileSync } from "node:fs";
import { getRunsDirForAgent, toIsoWithTz } from "./log.js";

/** The environment variable that marks every program a night starts. */
export const RUNS_MARK = "NIGHTTRACE_RUNS";

/** Part of the log line a new start writes about the programs it stopped (the Morning Brief skips that line). */
export const STILL_RUNNING_TEXT = "still running from the night process that stopped";

/** A running program: its process id and program name. */
export interface Program {
	pid: number;
	name: string;
}

function readText(path: string): string {
	try {
		return readFileSync(path, "latin1");
	} catch {
		return "";
	}
}

/** The process group of a process, or 0 when it cannot be read. */
function groupOf(pid: number, proc: string): number {
	// "/proc/<pid>/stat" is "pid (name) state ppid pgrp ...", and the name can hold spaces.
	const stat = readText(`${proc}/${pid}/stat`);
	const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
	return Number(fields[2]) || 0;
}

/** Programs started by a night that uses this runs folder, except the process self. Empty where there is no /proc. */
export function findPrograms(runsDir: string, self: number = process.pid, proc = "/proc"): Program[] {
	let entries: string[];
	try {
		entries = readdirSync(proc);
	} catch {
		return [];
	}
	const mark = `${RUNS_MARK}=${runsDir}`;
	const inRuns = (arg: string) => arg.startsWith(`${runsDir}/`) || arg.startsWith(`@${runsDir}/`);
	const found: Program[] = [];
	for (const entry of entries) {
		const pid = Number(entry);
		if (!Number.isInteger(pid) || pid <= 0 || pid === self) continue;
		// A program that already ended (a zombie) has an empty command line.
		const args = readText(`${proc}/${entry}/cmdline`).split("\0").filter((a) => a !== "");
		if (args.length === 0) continue;
		const name = args[0].split("/").at(-1) ?? args[0];
		const marked = readText(`${proc}/${entry}/environ`).split("\0").includes(mark);
		const tirion = name.includes("tirion") && args.some(inRuns);
		if (marked || tirion) found.push({ pid, name });
	}
	return found;
}

type Kill = (pid: number, signal: NodeJS.Signals) => void;

function sendKill(kill: Kill, pid: number): boolean {
	try {
		kill(pid, "SIGKILL");
		return true;
	} catch {
		// It ended on its own in the meantime.
		return false;
	}
}

/** Stop programs at once with SIGKILL. A program that leads its own process group is stopped with its whole group. */
export function stopPrograms(programs: Program[], proc = "/proc", kill: Kill = (pid, signal) => process.kill(pid, signal)): Program[] {
	return programs.filter((p) => sendKill(kill, groupOf(p.pid, proc) === p.pid ? -p.pid : p.pid));
}

/**
 * Find and stop the programs that a night with this runs folder started, except the process self.
 * Looks again after 300 ms, up to 3 times, because a Tirion can start a command just before it is stopped.
 * Returns what was stopped, as "name (pid)".
 */
export function stopNightPrograms(runsDir: string, self: number = process.pid, proc = "/proc"): string[] {
	const stopped = new Map<number, string>();
	for (let pass = 0; pass < 3; pass++) {
		const found = findPrograms(runsDir, self, proc).filter((p) => !stopped.has(p.pid));
		if (found.length === 0) break;
		for (const p of stopPrograms(found, proc)) stopped.set(p.pid, `${p.name} (${p.pid})`);
		Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
	}
	return [...stopped.values()];
}

/** Add one line to the night log at once, without waiting, like appendLog in log.ts (the stop handler exits right after it). */
export function logNow(agent: string, message: string): void {
	appendFileSync(`${getRunsDirForAgent()}/night-shift.log`, `${toIsoWithTz(new Date())}, ${agent}, ${message}\n`);
}