/**
 * The Fixer's Tirion under Omega's subagent supervisor (src/fix-sessions.ts).
 *   - a job's session name is safe for Tirion and differs for ids that differ only in case
 *   - a round runs under the supervisor, its exit code comes back, and the plain list has it
 *   - a round whose night process is killed stays "running"; the next start sweeps it, and the job carries on
 *     in its own Tirion session with the carry-on note, once
 *   - with the setting off Tirion runs directly and gets no session name
 *   - the Fixer's first round names the session, a later round resumes it
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createShellSubagentProfile, InMemoryTraceSink, LocalSandbox } from "@future-agi/omega-core";

const root = mkdtempSync(join(tmpdir(), "nighttrace-fix-sessions-"));
process.env.NIGHTTRACE_RUNS_DIR = join(root, "log");
delete process.env.NIGHT_FIX_SESSIONS;
const { CARRY_ON_NOTE, KILLED_TEXT, SESSIONS_FILE, SESSIONS_STORE, carryOnPrompt, checkSessions, fixSessionsOn, readSessions, runSupervised, sessionName, sweepKilled, wasKilled } = await import("../dist/fix-sessions.js");
const { buildTirionArgs } = await import("../dist/agents/jobs.js");

const LINE_BREAK = String.fromCharCode(10);
const log = () => readFileSync(join(root, "log", "night-shift.log"), "utf8");

/** A night folder. */
function night(name: string): string {
	const dir = join(root, name);
	mkdirSync(dir, { recursive: true });
	return dir;
}

/** One command as a subagent run, the way the Fixer passes Tirion. */
function command(dir: string, program: string, args: string[]) {
	return {
		task: "a test command",
		profile: createShellSubagentProfile({ id: `test-${program}`, name: "Test", command: program, args, timeoutMs: 60000 }),
		sandbox: new LocalSandbox({ mode: "local", root: dir, inheritEnv: true }),
		trace: new InMemoryTraceSink(),
		parent: { agentId: "Fixer" },
	};
}

test("fix sessions: a job's session name is safe for Tirion, and ids that differ only in case get different names", () => {
	const name = sessionName("/runs/night6", "sonar-AaKYT-sg6lLNtZW8rvCW");
	assert.equal(name, "nt-night6-sonar-AaKYT-sg6lLNtZW8rvCW-" + name?.slice(-8));
	assert.equal(sessionName("/runs/night6", "pkg-@babel/core")?.startsWith("nt-night6-pkg--babel-core-"), true);
	assert.notEqual(sessionName("/runs/night6", "sonar-ABC")?.toLowerCase(), sessionName("/runs/night6", "sonar-abc")?.toLowerCase());
	assert.equal((sessionName("/runs/night6", "x".repeat(300)) ?? "").length <= 128, true);
	assert.equal(sessionName("/runs/night6", "job-1", "off"), undefined);
	assert.equal(fixSessionsOn(undefined), true);
	assert.equal(fixSessionsOn(" OFF "), false);
});

test("fix sessions: a round runs under Omega's supervisor, its exit code comes back, and the list has it", async () => {
	const dir = night("night-a");
	const ok = await runSupervised(dir, "job-1", 1, command(dir, "sh", ["-c", "echo done"]));
	assert.equal(ok.exitCode, 0);
	assert.equal(ok.stdout.trim(), "done");
	const failed = await runSupervised(dir, "job-1", 2, command(dir, "sh", ["-c", "exit 3"]));
	assert.equal(failed.exitCode, 3);

	assert.equal(existsSync(join(dir, SESSIONS_STORE)), true);
	const list = readSessions(dir);
	assert.deepEqual(list.map((s: { job: string; round: number; status: string; exitCode: number | null }) => [s.job, s.round, s.status, s.exitCode]), [["job-1", 1, "succeeded", 0], ["job-1", 2, "failed", 3]]);
	assert.equal(wasKilled(dir, "job-1"), false);
	assert.equal(await carryOnPrompt(dir, "job-1", "Fix the issue."), "Fix the issue.");
	assert.deepEqual(await sweepKilled(dir), []);

	const check = checkSessions("night-a", dir);
	assert.equal(check.result, "PASS");
	assert.ok(check.detail.includes("2 Tirion round(s) under Omega's subagent supervisor: 1 succeeded, 1 failed, 0 of them cut off by a stop of the night"));
});

test("fix sessions: a round cut off by kill -9 is swept at the next start, and the job carries on in its session, once", async () => {
	const dir = night("night-kill");
	// A second process plays the night: it starts a long round under the supervisor and is killed in its middle.
	const script = [
		"const { runSupervised } = await import(process.argv[1]);",
		"const { createShellSubagentProfile, InMemoryTraceSink, LocalSandbox } = await import('@future-agi/omega-core');",
		"const dir = process.argv[2];",
		"const run = runSupervised(dir, 'job-cut', 2, { task: 'a long round', profile: createShellSubagentProfile({ id: 'long', name: 'Long', command: 'sleep', args: ['31.7'], timeoutMs: 60000 }), sandbox: new LocalSandbox({ mode: 'local', root: dir, inheritEnv: true }), trace: new InMemoryTraceSink(), parent: { agentId: 'Fixer' } });",
		"setTimeout(() => console.log('going'), 700);",
		"await run;",
	].join(LINE_BREAK);
	const child = spawn(process.execPath, ["--input-type=module", "-e", script, join(import.meta.dirname, "..", "dist", "fix-sessions.js"), dir], { cwd: join(import.meta.dirname, ".."), stdio: ["ignore", "pipe", "inherit"], env: process.env });
	await new Promise((resolve) => {
		child.stdout.once("data", resolve);
		child.once("exit", resolve);
	});
	child.kill("SIGKILL");
	await new Promise((resolve) => child.once("exit", resolve));
	try {
		execFileSync("pkill", ["-f", "sleep 31.7"]);
	} catch {
		// nothing left to stop
	}

	assert.deepEqual(readSessions(dir).map((s: { job: string; status: string }) => [s.job, s.status]), [["job-cut", "running"]]);
	assert.equal(wasKilled(dir, "job-cut"), false);

	// The next start of the night
	assert.deepEqual(await sweepKilled(dir), ["job-cut"]);
	const swept = readSessions(dir);
	assert.deepEqual([swept[0].job, swept[0].round, swept[0].status, swept[0].message], ["job-cut", 2, "failed", KILLED_TEXT]);
	assert.ok(log().includes("Omega's supervisor: 1 Tirion run(s) were going when the night was stopped (job-cut). Each of these jobs carries on in its own Tirion session."));
	assert.equal(wasKilled(dir, "job-cut"), true);
	assert.equal(wasKilled(dir, "another-job"), false);

	const prompt = await carryOnPrompt(dir, "job-cut", "Fix the issue.");
	assert.equal(prompt, [CARRY_ON_NOTE, "", "Fix the issue."].join(LINE_BREAK));
	assert.ok(log().includes(`Fixer, job-cut: carries on in its Tirion session ${sessionName(dir, "job-cut")} after the stop`));

	// After the job's next round the note is not added again
	await runSupervised(dir, "job-cut", 1, command(dir, "sh", ["-c", "echo carried on"]));
	assert.equal(wasKilled(dir, "job-cut"), false);
	assert.equal(await carryOnPrompt(dir, "job-cut", "Fix the issue."), "Fix the issue.");
	assert.ok(checkSessions("night-kill", dir).detail.includes("2 Tirion round(s) under Omega's subagent supervisor: 1 succeeded, 1 failed, 1 of them cut off by a stop of the night"));
});

test("fix sessions: with the setting off Tirion runs directly, and nothing is swept or added", async () => {
	const dir = night("night-off");
	process.env.NIGHT_FIX_SESSIONS = "off";
	try {
		const result = await runSupervised(dir, "job-1", 1, command(dir, "sh", ["-c", "echo direct"]));
		assert.equal(result.stdout.trim(), "direct");
		assert.equal(existsSync(join(dir, SESSIONS_STORE)), false);
		assert.deepEqual(await sweepKilled(dir), []);
		assert.equal(await carryOnPrompt(dir, "job-1", "Fix the issue."), "Fix the issue.");
	} finally {
		delete process.env.NIGHT_FIX_SESSIONS;
	}
	assert.deepEqual(readSessions(dir), []);
	assert.deepEqual(await sweepKilled(dir), []);
});

test("fix sessions: the Fixer's first round names the job's session, and a later round resumes it", () => {
	const base = { target: "/tmp/target", provider: "ollama", model: "qwen3-coder", resultFile: "/tmp/result.json", timeoutSeconds: 1800 };
	const first = buildTirionArgs({ ...base, promptArg: "@/tmp/prompt.txt", name: "nt-night6-job-1-0a1b2c3d" });
	assert.equal(first[0], "--prompt");
	assert.deepEqual(first.slice(-3), ["--session-id", "nt-night6-job-1-0a1b2c3d", "--resume-existing"]);
	const later = buildTirionArgs({ ...base, promptArg: "Continue.", session: "sess_abc123", name: "nt-night6-job-1-0a1b2c3d" });
	assert.deepEqual(later.slice(0, 2), ["--resume", "sess_abc123"]);
	assert.equal(later.includes("--session-id"), false);
	assert.equal(buildTirionArgs({ ...base, promptArg: "@/tmp/prompt.txt" }).includes("--session-id"), false);
});

test("fix sessions: verify names a list it cannot read and a round without a job", () => {
	const dir = night("night-bad");
	writeFileSync(join(dir, SESSIONS_FILE), JSON.stringify([{ job: "", round: 1, status: "succeeded", startedAt: "", endedAt: "", exitCode: 0, message: "" }]));
	assert.equal(checkSessions("night-bad", dir).result, "FAIL");
	assert.ok(checkSessions("night-bad", dir).detail.includes("a round without a job, a number or a status (no job)"));
	writeFileSync(join(dir, SESSIONS_FILE), "this is not JSON");
	assert.ok(checkSessions("night-bad", dir).detail.includes("the list of sessions cannot be read"));
	assert.equal(wasKilled(dir, "job-1"), false);
	rmSync(root, { recursive: true, force: true });
});
