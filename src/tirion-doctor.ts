/**
 * Tirion's own doctor before a night.
 *
 * "tirion doctor --json" checks the machine Tirion runs on: its settings, the provider and whether the model's
 * server answers, the session store, git, and the shell sandbox that every command of the Fixer runs in.
 * It takes about two seconds and calls no model.
 *
 * A night starts only when the checks a night depends on did not fail, and when the sandbox check is fully ok:
 * a Fixer whose commands run outside a sandbox is not what we leave alone for a night. A failed check that a night
 * does not depend on (the browser, an editor integration) is written to the night log and does not stop the night.
 *
 * What the doctor said is kept in runs/<night>/tirion-doctor.json: the version, the counts, and the status of the
 * checks a night depends on. Only names and statuses are kept, no paths of this machine.
 * When Tirion is not there or its answer cannot be read, the night log says so and the night goes on: the other
 * start checks stay in place. NIGHT_DOCTOR=off leaves the doctor out.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appendLog } from "./log.js";
import { runCommand, type RunResult } from "./run.js";
import { findTirion } from "./tools.js";
import type { Check } from "./verify.js";

/** What the doctor said, in the night's folder. */
export const DOCTOR_FILE = "tirion-doctor.json";

/** A check with one of these names, or a name that starts with one of them and a colon, is one a night depends on. */
export const NEEDED_CHECKS = ["config", "providers", "provider", "network", "sandbox", "session_store", "state_store", "git"];

const DOCTOR_TIMEOUT_MS = 60000;
const LINE_BREAK = String.fromCharCode(10);

/** Runs a program in a folder. The night passes runCommand; a test passes its own. */
export type DoctorRun = (prog: string, args: string[], opts: { cwd: string; timeout: number }) => Promise<RunResult>;

/** What is kept of one doctor run. */
export interface DoctorReport {
	version: string;
	checks: number;
	ok: number;
	warnings: number;
	failures: number;
	/** The checks a night depends on, with their status. */
	needed: { name: string; status: string }[];
	/** Failed checks a night does not depend on. */
	otherFailed: string[];
}

/** On unless NIGHT_DOCTOR is off. */
export function doctorOn(setting: string | undefined = process.env.NIGHT_DOCTOR): boolean {
	return (setting ?? "on").trim().toLowerCase() !== "off";
}

/** True for a check a night depends on: "sandbox", "sandbox:start", "network:ollama". */
export function neededCheck(name: string): boolean {
	return NEEDED_CHECKS.includes(name.split(":")[0]);
}

/** Tirion's JSON answer as a report, or undefined when it cannot be read. */
export function readDoctor(stdout: string): DoctorReport | undefined {
	try {
		const data = (JSON.parse(stdout) as { data?: { version?: string; checks?: { name?: string; status?: string }[] } }).data;
		if (!data || !Array.isArray(data.checks) || data.checks.length === 0) return undefined;
		const checks = data.checks.map((check) => ({ name: String(check.name ?? ""), status: String(check.status ?? "") }));
		const count = (status: string) => checks.filter((check) => check.status === status).length;
		const failed = checks.filter((check) => check.status !== "ok" && check.status !== "warn");
		return {
			version: String(data.version ?? ""),
			checks: checks.length,
			ok: count("ok"),
			warnings: count("warn"),
			failures: failed.length,
			needed: checks.filter((check) => neededCheck(check.name)),
			otherFailed: failed.filter((check) => !neededCheck(check.name)).map((check) => check.name),
		};
	} catch {
		return undefined;
	}
}

/** Why a night must not start on this report, or undefined when it may. */
export function doctorProblem(report: DoctorReport): string | undefined {
	const failed = report.needed.filter((check) => check.status !== "ok" && check.status !== "warn").map((check) => check.name);
	if (failed.length > 0) return `Tirion's doctor: ${failed.join(", ")} failed`;
	const sandbox = report.needed.filter((check) => check.name.split(":")[0] === "sandbox");
	if (sandbox.length === 0) return "Tirion's doctor did not check the shell sandbox";
	const weak = sandbox.filter((check) => check.status !== "ok").map((check) => check.name);
	if (weak.length > 0) return `Tirion's doctor: the shell sandbox is not fully ok (${weak.join(", ")})`;
	return undefined;
}

/** One short line for the night log. */
export function doctorSummary(report: DoctorReport): string {
	const other = report.otherFailed.length > 0 ? `; failed checks a night does not depend on: ${report.otherFailed.join(", ")}` : "";
	return `Tirion's doctor (${report.version}): ${report.checks} checks, ${report.ok} ok, ${report.warnings} warnings, ${report.failures} failed; the ${report.needed.length} checks a night depends on: ${doctorProblem(report) ? "NOT ok" : "ok"}${other}`;
}

/**
 * Run the doctor before a night and keep what it said in the night's folder.
 * Gives the reason the night must not start, or undefined when it may.
 */
export async function doctorBeforeNight(nightDir: string, target: string, run: DoctorRun = runCommand, tirion: string | undefined = findTirion(), setting: string | undefined = process.env.NIGHT_DOCTOR): Promise<string | undefined> {
	if (!doctorOn(setting)) return undefined;
	if (!tirion) {
		await appendLog("NightTrace", "Tirion's doctor could not run: no tirion program was found");
		return undefined;
	}
	const result = await run(tirion, ["doctor", "--json", "--no-update-check"], { cwd: target, timeout: DOCTOR_TIMEOUT_MS });
	const report = readDoctor(result.stdout);
	if (!report) {
		await appendLog("NightTrace", `Tirion's doctor could not be read (exit code ${result.exitCode})`);
		return undefined;
	}
	mkdirSync(nightDir, { recursive: true });
	writeFileSync(join(nightDir, DOCTOR_FILE), JSON.stringify(report, null, 2) + LINE_BREAK);
	await appendLog("NightTrace", doctorSummary(report));
	const problem = doctorProblem(report);
	return problem ? `${problem}. Tirion's own doctor does not call this machine fit for a night.` : undefined;
}

/** The check "Tirion doctor" of npm run verify: the kept report can be read, and the night started on a report without a problem. */
export function checkDoctor(night: string, nightDir: string): Check {
	const name = "Tirion doctor";
	try {
		const report = JSON.parse(readFileSync(join(nightDir, DOCTOR_FILE), "utf8")) as DoctorReport;
		const problem = doctorProblem(report);
		return { night, name, result: problem ? "FAIL" : "PASS", detail: problem ?? doctorSummary(report) };
	} catch (error) {
		return { night, name, result: "FAIL", detail: `the doctor's report cannot be read: ${error instanceof Error ? error.message : String(error)}` };
	}
}

/** True when the night kept a doctor report. */
export function hasDoctor(nightDir: string): boolean {
	return existsSync(join(nightDir, DOCTOR_FILE));
}
