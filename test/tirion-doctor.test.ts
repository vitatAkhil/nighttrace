/**
 * Tirion's own doctor before a night (src/tirion-doctor.ts).
 *   - a healthy answer lets the night start, and what the doctor said is kept with names and statuses only
 *   - a failed check a night depends on stops the night; so does a sandbox that is not fully ok
 *   - a failed check a night does not depend on is named and does not stop the night
 *   - no Tirion, an answer that cannot be read and NIGHT_DOCTOR=off let the night start
 *   - with a real Tirion: the doctor answers, and its answer can be read
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "nighttrace-doctor-"));
process.env.NIGHTTRACE_RUNS_DIR = join(root, "log");
delete process.env.NIGHT_DOCTOR;
const { DOCTOR_FILE, checkDoctor, doctorBeforeNight, doctorOn, doctorProblem, doctorSummary, hasDoctor, neededCheck, readDoctor } = await import("../dist/tirion-doctor.js");
const { findTirion } = await import("../dist/tools.js");

const log = () => readFileSync(join(root, "log", "night-shift.log"), "utf8");
const HEALTHY: [string, string][] = [["config", "ok"], ["providers", "ok"], ["provider:ollama", "ok"], ["network:ollama", "ok"], ["browser", "warn"], ["session_store", "ok"], ["state_store", "ok"], ["git", "ok"], ["sandbox", "ok"], ["sandbox:binary", "ok"], ["sandbox:start", "ok"], ["memory", "warn"]];

/** Tirion's answer for these checks. Every check has a detail with a path, as the real answer has. */
function answer(checks: [string, string][]): string {
	return JSON.stringify({ schema: 1, command: "doctor.report", data: { version: "0.5.0.983", ok: true, checks: checks.map(([name, status]) => ({ name, status, detail: "root /home/sam/project" })) } });
}

/** A runner that answers like Tirion and keeps what it was asked. */
function fakeRun(stdout: string, calls: { prog: string; args: string[]; cwd: string }[] = []) {
	return async (prog: string, args: string[], opts: { cwd: string; timeout: number }) => {
		calls.push({ prog, args, cwd: opts.cwd });
		return { exitCode: 0, stdout, stderr: "" };
	};
}

/** HEALTHY with other statuses for some checks. */
function withStatus(changes: Record<string, string>): [string, string][] {
	return HEALTHY.map(([name, status]) => [name, changes[name] ?? status]);
}

test("tirion doctor: a healthy answer lets the night start, and names and statuses are kept, no paths", async () => {
	const dir = join(root, "night-ok");
	const calls: { prog: string; args: string[]; cwd: string }[] = [];
	assert.equal(await doctorBeforeNight(dir, "/tmp/target", fakeRun(answer(HEALTHY), calls), "/bin/tirion"), undefined);
	assert.deepEqual(calls, [{ prog: "/bin/tirion", args: ["doctor", "--json", "--no-update-check"], cwd: "/tmp/target" }]);

	const kept = readFileSync(join(dir, DOCTOR_FILE), "utf8");
	assert.equal(kept.includes("/home/sam"), false);
	const report = JSON.parse(kept);
	assert.deepEqual([report.version, report.checks, report.ok, report.warnings, report.failures], ["0.5.0.983", 12, 10, 2, 0]);
	assert.deepEqual(report.needed.map((check: { name: string }) => check.name), ["config", "providers", "provider:ollama", "network:ollama", "session_store", "state_store", "git", "sandbox", "sandbox:binary", "sandbox:start"]);
	assert.ok(log().includes("NightTrace, Tirion's doctor (0.5.0.983): 12 checks, 10 ok, 2 warnings, 0 failed; the 10 checks a night depends on: ok"));

	assert.equal(hasDoctor(dir), true);
	assert.equal(hasDoctor(join(root, "no-night")), false);
	const check = checkDoctor("night-ok", dir);
	assert.deepEqual([check.name, check.result], ["Tirion doctor", "PASS"]);
	assert.equal(neededCheck("network:ollama"), true);
	assert.equal(neededCheck("browser"), false);
	assert.equal(doctorOn(undefined), true);
	assert.equal(doctorOn(" OFF "), false);
});

test("tirion doctor: a failed check a night depends on stops the night", async () => {
	const dir = join(root, "night-model-down");
	const problem = await doctorBeforeNight(dir, "/tmp/target", fakeRun(answer(withStatus({ "network:ollama": "fail", git: "error" }))), "/bin/tirion");
	assert.equal(problem, "Tirion's doctor: network:ollama, git failed. Tirion's own doctor does not call this machine fit for a night.");
	assert.ok(log().includes("the 10 checks a night depends on: NOT ok"));
	const check = checkDoctor("night-model-down", dir);
	assert.deepEqual([check.result, check.detail], ["FAIL", "Tirion's doctor: network:ollama, git failed"]);
});

test("tirion doctor: a sandbox that is not fully ok stops the night, and so does an answer without a sandbox check", () => {
	assert.equal(doctorProblem(readDoctor(answer(withStatus({ "sandbox:start": "warn" })))), "Tirion's doctor: the shell sandbox is not fully ok (sandbox:start)");
	assert.equal(doctorProblem(readDoctor(answer(withStatus({ sandbox: "fail" })))), "Tirion's doctor: sandbox failed");
	const noSandbox = HEALTHY.filter(([name]) => !name.startsWith("sandbox"));
	assert.equal(doctorProblem(readDoctor(answer(noSandbox))), "Tirion's doctor did not check the shell sandbox");
	assert.equal(doctorProblem(readDoctor(answer(HEALTHY))), undefined);
});

test("tirion doctor: a failed check a night does not depend on is named and does not stop the night", async () => {
	const dir = join(root, "night-browser");
	assert.equal(await doctorBeforeNight(dir, "/tmp/target", fakeRun(answer(withStatus({ browser: "fail" }))), "/bin/tirion"), undefined);
	const report = JSON.parse(readFileSync(join(dir, DOCTOR_FILE), "utf8"));
	assert.deepEqual([report.failures, report.otherFailed], [1, ["browser"]]);
	assert.ok(doctorSummary(report).endsWith("the 10 checks a night depends on: ok; failed checks a night does not depend on: browser"));
	assert.equal(checkDoctor("night-browser", dir).result, "PASS");
});

test("tirion doctor: no Tirion, an answer that cannot be read and NIGHT_DOCTOR=off let the night start", async () => {
	const dir = join(root, "night-none");
	const calls: { prog: string; args: string[]; cwd: string }[] = [];
	assert.equal(await doctorBeforeNight(dir, "/tmp/target", fakeRun(answer(HEALTHY), calls), ""), undefined);
	assert.ok(log().includes("Tirion's doctor could not run: no tirion program was found"));
	assert.equal(await doctorBeforeNight(dir, "/tmp/target", fakeRun(answer(withStatus({ sandbox: "fail" })), calls), "/bin/tirion", "off"), undefined);
	assert.deepEqual(calls, []);
	for (const stdout of ["this is not JSON", JSON.stringify({ data: { checks: [] } }), JSON.stringify({ schema: 1 })]) {
		assert.equal(await doctorBeforeNight(dir, "/tmp/target", fakeRun(stdout), "/bin/tirion"), undefined);
		assert.equal(readDoctor(stdout), undefined);
	}
	assert.ok(log().includes("Tirion's doctor could not be read (exit code 0)"));
	assert.equal(existsSync(join(dir, DOCTOR_FILE)), false);

	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, DOCTOR_FILE), "this is not JSON");
	assert.ok(checkDoctor("night-none", dir).detail.startsWith("the doctor's report cannot be read"));
});

test("tirion doctor: a real Tirion answers, and its answer can be read", { skip: !findTirion() }, async () => {
	const dir = join(root, "night-real");
	await doctorBeforeNight(dir, root, undefined, findTirion());
	const report = JSON.parse(readFileSync(join(dir, DOCTOR_FILE), "utf8"));
	assert.ok(report.checks > 10, `the doctor gave ${report.checks} checks`);
	assert.ok(report.needed.some((check: { name: string }) => check.name === "sandbox"));
	assert.ok(report.version.length > 0);
	rmSync(root, { recursive: true, force: true });
});
