/**
 * Stopping a night in the middle of a fix: the programs it started must not keep running.
 *
 * A fake Tirion starts a command in its own session (as Tirion does) and keeps working.
 * - SIGTERM to the night process (as a closed terminal, Ctrl+C or kill do): the night stops the fake Tirion
 *   and its command itself, writes it to the log, and exits with code 143.
 * - SIGKILL to the night process: the fake Tirion and its command keep running. The next start stops them
 *   before it does any work, writes it to the log, and goes on with the job from the fix step.
 * Hermetic: fake tirion, fake gh, a local git origin, no network.
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { stopNightPrograms, STILL_RUNNING_TEXT } from "../dist/leftovers.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const linux = process.platform === "linux";

interface Setup {
	runsDir: string;
	target: string;
	pidsFile: string;
	env: NodeJS.ProcessEnv;
}

interface Night {
	child: ChildProcess;
	exit: Promise<{ code: number | null; signal: string | null }>;
}

/** True while the process runs. A process that ended but was not collected yet has an empty command line. */
function running(pid: number): boolean {
	try {
		return readFileSync(`/proc/${pid}/cmdline`, "latin1").length > 0;
	} catch {
		return false;
	}
}

async function waitFor(what: string, ok: () => boolean, ms = 30_000): Promise<void> {
	const start = Date.now();
	while (!ok()) {
		if (Date.now() - start > ms) throw new Error(`timed out waiting for ${what}`);
		await new Promise((r) => setTimeout(r, 100));
	}
}

function logText(runsDir: string): string {
	try {
		return readFileSync(join(runsDir, "night-shift.log"), "utf8");
	} catch {
		return "";
	}
}

function logLine(runsDir: string, text: string): string {
	return logText(runsDir).split("\n").find((l) => l.includes(text)) ?? "";
}

/** The fake Tirion's process id and its command's process id, once it has written them. */
function fakePids(pidsFile: string): number[] {
	try {
		return readFileSync(pidsFile, "utf8").split(" ").map(Number).filter((n) => n > 0);
	} catch {
		return [];
	}
}

/** A runs folder with a git target, a fake gh, a fake Tirion and one seeded SonarQube job. */
function setUp(): Setup {
	const runsDir = mkdtempSync(join(tmpdir(), "nighttrace-stop-"));
	const target = join(runsDir, "target");
	const origin = join(runsDir, "origin.git");
	const nightDir = join(runsDir, "stop-night");
	mkdirSync(target);
	mkdirSync(origin);
	mkdirSync(join(nightDir, "jobs"), { recursive: true });
	const git = (cwd: string, ...args: string[]) => spawnSync("git", args, { cwd });
	git(origin, "init", "--bare");
	git(target, "init", "-b", "master");
	git(target, "config", "user.email", "test@nighttrace");
	git(target, "config", "user.name", "Test");
	writeFileSync(join(target, "README.md"), "# target");
	git(target, "add", "-A");
	git(target, "commit", "-m", "initial");
	git(target, "remote", "add", "origin", origin);
	git(target, "push", "-u", "origin", "master");
	// The fork check reads this URL; fetch and push go to the local origin.
	git(target, "config", "remote.origin.url", "https://github.com/vitatAkhil/node-schedule.git");
	git(target, "config", `url.${origin}.insteadOf`, "https://github.com/vitatAkhil/node-schedule.git");

	// The fake Tirion: the first time, it runs a command in its own session and keeps working for 5 minutes.
	const pidsFile = join(runsDir, "fake-tirion.pids");
	const counter = join(runsDir, "fake-tirion.count");
	const mjs = join(runsDir, "fake-tirion.mjs");
	writeFileSync(mjs, `
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
const argv = process.argv.slice(2);
const arg = (flag) => argv[argv.indexOf(flag) + 1] ?? "";
let n = 1;
try { n = Number(readFileSync(${JSON.stringify(counter)}, "utf8")) + 1; } catch {}
writeFileSync(${JSON.stringify(counter)}, String(n));
if (n === 1) {
	const command = spawn("sleep", ["300"], { detached: true, stdio: "ignore" });
	writeFileSync(${JSON.stringify(pidsFile)}, process.pid + " " + command.pid);
	await new Promise((r) => setTimeout(r, 300000));
}
mkdirSync(join(arg("--cd"), "lib"), { recursive: true });
writeFileSync(join(arg("--cd"), "lib", "nightcrew-fix.txt"), "fixed");
const resultFile = arg("--result-file");
mkdirSync(dirname(resultFile), { recursive: true });
writeFileSync(resultFile, JSON.stringify({ session_id: "fake-" + n, exit_code: 0, final_text: "JOB DONE", tools: { calls: [] } }));
`);
	const tirion = join(runsDir, "fake-tirion.sh");
	writeFileSync(tirion, `#!/bin/sh\nexec node "${mjs}" "$@"\n`, { mode: 0o755 });

	// The fake gh: "pr create" prints a pull request URL, "pr view --json" prints its number; all else exits 0.
	const ghMjs = join(runsDir, "fake-gh.mjs");
	writeFileSync(ghMjs, `
const argv = process.argv.slice(2);
if (argv[0] === "pr" && argv[1] === "create") process.stdout.write("https://github.com/test/test/pull/7");
if (argv[0] === "pr" && argv[1] === "view" && argv.includes("--json")) process.stdout.write(JSON.stringify({ number: 7, url: "https://github.com/test/test/pull/7" }));
process.exit(0);
`);
	const gh = join(runsDir, "fake-gh.sh");
	writeFileSync(gh, `#!/bin/sh\nexec node "${ghMjs}" "$@"\n`, { mode: 0o755 });

	// Scout is done: one SonarQube issue, so the Lead makes one job.
	const issue = { key: "A1", type: "CODE_SMELL", severity: "MINOR", message: "fix A", file: "lib/nightcrew-fix.txt", line: 1 };
	writeFileSync(join(nightDir, "scout.json"), JSON.stringify({ flakyTests: [], outdatedPackages: [], sonarQubeIssues: [issue] }));
	writeFileSync(join(nightDir, "state.json"), JSON.stringify({
		step: "scout",
		target,
		scout: { testsDone: true, outdatedDone: true, sonarDone: true, flakyTests: [], outdatedPackages: [], sonarQubeIssues: [issue] },
	}));

	const env = {
		...process.env,
		NIGHT_TZ: "Asia/Kolkata",
		NIGHT_NAME: "stop-night",
		NIGHTTRACE_RUNS_DIR: runsDir,
		NIGHTTRACE_SKIP_PREFLIGHT: "1",
		NIGHT_LAST_JOB: "+50s",
		NIGHT_STOP: "+60s",
		NIGHT_DELIVER: "off",
		TIRION_BIN: tirion,
		GH_BIN: gh,
		SONAR_HOST_URL: "http://127.0.0.1:9",
		NIGHTTRACE_GATE_MAX_MS: "200",
		NIGHTTRACE_GATE_POLL_MS: "20",
		NIGHTTRACE_IDLE_MS: "200",
		NIGHTTRACE_RETRY_WAIT_MS: "100",
	};
	return { runsDir, target, pidsFile, env };
}

function startNight(s: Setup): Night {
	const child = spawn("node", [join(ROOT, "dist/cli.js"), "--target", s.target], { env: s.env, cwd: ROOT, stdio: "ignore" });
	const exit = new Promise<{ code: number | null; signal: string | null }>((resolve) => child.once("exit", (code, signal) => resolve({ code, signal })));
	return { child, exit };
}

function cleanUp(s: Setup, nights: Night[]): void {
	for (const n of nights) n.child.kill("SIGKILL");
	stopNightPrograms(s.runsDir);
	rmSync(s.runsDir, { recursive: true, force: true });
}

test("SIGTERM in the middle of a fix: the night stops Tirion and its command, then exits", { skip: !linux, timeout: 90_000 }, async () => {
	const s = setUp();
	const night = startNight(s);
	try {
		await waitFor("the fake Tirion and its command", () => fakePids(s.pidsFile).length === 2);
		const [tirion, command] = fakePids(s.pidsFile);
		assert.ok(running(tirion) && running(command));

		night.child.kill("SIGTERM");
		assert.deepStrictEqual(await night.exit, { code: 143, signal: null });
		await waitFor("the fake Tirion and its command to stop", () => !running(tirion) && !running(command), 5_000);
		const line = logLine(s.runsDir, "got SIGTERM (kill): stopped ");
		assert.ok(line.includes(`(${tirion})`) && line.includes(`sleep (${command})`), `log line: ${line}`);
	} finally {
		cleanUp(s, [night]);
	}
});

test("SIGKILL in the middle of a fix: the next start stops what was left running, then goes on from the fix step", { skip: !linux, timeout: 90_000 }, async () => {
	const s = setUp();
	const nights = [startNight(s)];
	try {
		await waitFor("the fake Tirion and its command", () => fakePids(s.pidsFile).length === 2);
		const [tirion, command] = fakePids(s.pidsFile);

		nights[0].child.kill("SIGKILL");
		await nights[0].exit;
		await new Promise((r) => setTimeout(r, 500));
		assert.ok(running(tirion) && running(command), "after SIGKILL the fake Tirion and its command still run");

		nights.push(startNight(s));
		await waitFor("the start-up line about them", () => logLine(s.runsDir, STILL_RUNNING_TEXT) !== "");
		const line = logLine(s.runsDir, STILL_RUNNING_TEXT);
		assert.ok(line.includes(`(${tirion})`) && line.includes(`sleep (${command})`), `log line: ${line}`);
		await waitFor("the fake Tirion and its command to stop", () => !running(tirion) && !running(command), 5_000);
		await waitFor("the job to go on from the fix step", () => logText(s.runsDir).includes(": resume at fix"));
	} finally {
		cleanUp(s, nights);
	}
});