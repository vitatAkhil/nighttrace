import { test } from "node:test";
import assert from "node:assert";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findPrograms, stopPrograms, stopNightPrograms, RUNS_MARK, STILL_RUNNING_TEXT } from "../dist/leftovers.js";
import { restarts } from "../dist/brief-facts.js";

const RUNS = "/home/u/nightcrew/runs";

/** A fake /proc folder: one folder per process, with its cmdline, environ and stat files. */
function fakeProc(list: Record<string, { args: string[]; env?: string[]; group?: number }>): string {
	const proc = mkdtempSync(join(tmpdir(), "nighttrace-proc-"));
	for (const [pid, p] of Object.entries(list)) {
		mkdirSync(join(proc, pid));
		writeFileSync(join(proc, pid, "cmdline"), p.args.map((a) => `${a}\0`).join(""));
		if (p.env) writeFileSync(join(proc, pid, "environ"), p.env.map((a) => `${a}\0`).join(""));
		writeFileSync(join(proc, pid, "stat"), `${pid} (a name) S 1 ${p.group ?? 1} 1 0`);
	}
	return proc;
}

test("findPrograms finds the marked programs and the Tirion runs of this runs folder only", () => {
	const proc = fakeProc({
		"101": { args: ["/usr/bin/bash", "-c", "npm test"], env: ["HOME=/home/u", `${RUNS_MARK}=${RUNS}`] },
		"102": { args: ["/usr/bin/bash"], env: [`${RUNS_MARK}=/home/u/other/runs`] },
		"103": { args: ["/home/u/.local/bin/tirion", "--prompt", `@${RUNS}/night4/jobs/a.prompt.txt`, "--cd", "/home/u/winston"] },
		"104": { args: ["tail", "-f", `${RUNS}/night-shift.log`], env: ["HOME=/home/u"] },
		"105": { args: ["/home/u/.local/bin/tirion", "--result-file", `${RUNS}2/night4/jobs/a.tirion.1.json`] },
		"106": { args: [], env: [`${RUNS_MARK}=${RUNS}`] },
		"107": { args: ["node", "dist/cli.js"], env: [`${RUNS_MARK}=${RUNS}`] },
		"108": { args: ["sleep", "60"], env: [`${RUNS_MARK}=${RUNS}2`] },
	});
	mkdirSync(join(proc, "self"));
	try {
		const found = findPrograms(RUNS, 107, proc).sort((a, b) => a.pid - b.pid);
		assert.deepStrictEqual(found, [{ pid: 101, name: "bash" }, { pid: 103, name: "tirion" }]);
		assert.deepStrictEqual(findPrograms(RUNS, 1, join(proc, "missing")), [], "no /proc: nothing found");
	} finally {
		rmSync(proc, { recursive: true, force: true });
	}
});

test("stopPrograms stops a group leader with its whole group, and other programs alone", () => {
	const proc = fakeProc({ "201": { args: ["bash"], group: 201 }, "202": { args: ["tirion"], group: 99 }, "203": { args: ["sleep"], group: 203 } });
	try {
		const sent: [number, string][] = [];
		const kill = (pid: number, signal: string) => {
			if (pid === -203) throw new Error("ESRCH: it ended already");
			sent.push([pid, signal]);
		};
		const programs = [{ pid: 201, name: "bash" }, { pid: 202, name: "tirion" }, { pid: 203, name: "sleep" }];
		const stopped = stopPrograms(programs, proc, kill);
		assert.deepStrictEqual(sent, [[-201, "SIGKILL"], [202, "SIGKILL"]]);
		assert.deepStrictEqual(stopped.map((p) => p.pid), [201, 202]);
	} finally {
		rmSync(proc, { recursive: true, force: true });
	}
});

test("stopNightPrograms stops a real marked program in its own session, and only that one", { skip: !existsSync("/proc/self/environ") }, async () => {
	const runs = mkdtempSync(join(tmpdir(), "nighttrace-runs-"));
	const start = (mark: string) => spawn("sleep", ["30"], { detached: true, stdio: "ignore", env: { ...process.env, [RUNS_MARK]: mark } });
	const mine = start(runs);
	const other = start(`${runs}-other`);
	const ended = new Promise<string | null>((resolve) => mine.once("exit", (_code, signal) => resolve(signal)));
	try {
		assert.deepStrictEqual(stopNightPrograms(runs), [`sleep (${mine.pid})`]);
		assert.strictEqual(await ended, "SIGKILL");
		assert.ok(readFileSync(`/proc/${other.pid}/cmdline`, "latin1").startsWith("sleep"), "the program of another runs folder still runs");
	} finally {
		other.kill("SIGKILL");
		mine.kill("SIGKILL");
		rmSync(runs, { recursive: true, force: true });
	}
});

test("the Morning Brief does not take the start-up line about stopped programs as the stop time", () => {
	const starts = [
		{ at: "2026-12-21T23:00:00+05:30", ms: 0, pid: 1 },
		{ at: "2026-12-21T23:38:55+05:30", ms: 0, pid: 2 },
	];
	const log = [
		"2026-12-21T23:38:22+05:30, Fixer, job-a: round 1",
		`2026-12-21T23:38:54+05:30, NightTrace, found 2 programs ${STILL_RUNNING_TEXT}: tirion (335), bash (1540). Stopped them before going on.`,
		"2026-12-21T23:38:55+05:30, NightTrace, start 2 of this night; the first start was 2026-12-21T23:00:00+05:30",
		"2026-12-21T23:38:56+05:30, Jobs, job-a: resume at fix",
	];
	assert.deepStrictEqual(restarts("/no/such/night", starts, log), [{ stoppedAt: "2026-12-21T23:38:22+05:30", seconds: 33, step: "fix" }]);
});