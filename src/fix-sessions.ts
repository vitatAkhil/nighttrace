/**
 * The Fixer's Tirion runs under Omega's subagent supervisor, and a fix that was killed carries on in its own session.
 *
 * Two things work together:
 *
 *   1. Omega's SubagentSupervisor starts every Tirion round of the Fixer and keeps a session record of it in
 *      Omega's FileSubagentSessionStore. A record says which job and round it was and how it ended. When the night
 *      process is killed, the record of the round that was going stays "running". The next start sweeps it
 *      (sweepStaleSessions): the record becomes "failed" with the reason, and the night knows which job was cut off.
 *
 *   2. Every job has one Tirion session with a name that NightTrace chooses (--session-id, --resume-existing).
 *      When the job's fix starts again after a kill, Tirion reopens that session with the conversation so far, and
 *      the first lines of the prompt tell the model to carry on and not to start over.
 *
 * Omega keeps its store encrypted. runs/<night>/fix-sessions.json is the same list in plain JSON, for npm run verify
 * and for a reader. NIGHT_FIX_SESSIONS=off runs Tirion as before: no supervisor, a new session after a kill.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { CommandSubagentRunner, FileSubagentSessionStore, SubagentSupervisor, type SubagentRunInput, type SubagentRunResult } from "@future-agi/omega-core";
import { appendLog } from "./log.js";
import type { Check } from "./verify.js";

/** Omega's session store of one night. */
export const SESSIONS_STORE = "subagents.store";

/** The same sessions as a plain list. */
export const SESSIONS_FILE = "fix-sessions.json";

/** Why a swept session failed. */
export const KILLED_TEXT = "the night process was stopped while this Tirion run was going";

/** What the model reads first when its job carries on after a stop. */
export const CARRY_ON_NOTE = "NightTrace was stopped in the middle of this job and has started again. Your earlier work in this session and the files you already changed are still there. Look at what is already done, carry on from where you stopped, and do not start over.";

const LINE_BREAK = String.fromCharCode(10);

/** One Tirion round of the Fixer, as the plain list keeps it. */
export interface FixSession {
	job: string;
	round: number;
	status: string;
	startedAt: string;
	endedAt: string;
	exitCode: number | null;
	message: string;
}

/** On unless NIGHT_FIX_SESSIONS is off. */
export function fixSessionsOn(setting: string | undefined = process.env.NIGHT_FIX_SESSIONS): boolean {
	return (setting ?? "on").trim().toLowerCase() !== "off";
}

/**
 * The name of a job's Tirion session: letters, digits, dots, underscores and hyphens, at most 128 characters.
 * Tirion compares names without regard to case, so the name ends with a few characters of a hash of the exact ids.
 * Undefined when the setting is off.
 */
export function sessionName(nightDir: string, jobId: string, setting: string | undefined = process.env.NIGHT_FIX_SESSIONS): string | undefined {
	if (!fixSessionsOn(setting)) return undefined;
	const night = basename(nightDir);
	const plain = Array.from(`${night}-${jobId}`).map((char) => ("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._-".includes(char) ? char : "-")).join("");
	const hash = createHash("sha256").update(`${night}/${jobId}`).digest("hex").slice(0, 8);
	return `nt-${plain.slice(0, 100)}-${hash}`;
}

const supervisors = new Map<string, { supervisor: SubagentSupervisor; store: FileSubagentSessionStore }>();

/** One supervisor per night, so that every round of this process is in one store. */
function supervised(nightDir: string) {
	const file = join(nightDir, SESSIONS_STORE);
	const held = supervisors.get(file);
	if (held) return held;
	const store = new FileSubagentSessionStore(file);
	const made = { supervisor: new SubagentSupervisor({ runner: new CommandSubagentRunner(), store, supervisorId: `nighttrace-${basename(nightDir)}` }), store };
	supervisors.set(file, made);
	return made;
}

/** Write Omega's session records as the plain list, oldest first. */
async function saveList(nightDir: string): Promise<FixSession[]> {
	const records = [...(await supervised(nightDir).store.list())].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
	const list = records.map((record) => ({
		job: String(record.metadata?.job ?? ""),
		round: Number(record.metadata?.round ?? 0),
		status: record.status,
		startedAt: record.startedAt ?? record.createdAt,
		endedAt: record.endedAt ?? "",
		exitCode: record.result?.exitCode ?? null,
		message: record.message ?? record.error ?? "",
	}));
	writeFileSync(join(nightDir, SESSIONS_FILE), JSON.stringify(list, null, 2) + LINE_BREAK);
	return list;
}

/** The plain list of a night. An empty list when there is none. */
export function readSessions(nightDir: string): FixSession[] {
	const file = join(nightDir, SESSIONS_FILE);
	if (!existsSync(file)) return [];
	return JSON.parse(readFileSync(file, "utf8")) as FixSession[];
}

/**
 * Run one Tirion round under Omega's supervisor and give its result.
 * With the setting off, or when the supervisor cannot start or record the round, Tirion runs directly, as before.
 */
export async function runSupervised(nightDir: string, jobId: string, round: number, input: SubagentRunInput): Promise<SubagentRunResult> {
	if (!fixSessionsOn()) return new CommandSubagentRunner().run(input);
	let result: SubagentRunResult | undefined;
	try {
		const { supervisor } = supervised(nightDir);
		const started = await supervisor.start({ ...input, metadata: { ...input.metadata, job: jobId, round } });
		await saveList(nightDir);
		result = (await supervisor.wait(started.id)).result;
		await saveList(nightDir);
	} catch (error) {
		await appendLog("Fixer", `${jobId}: Omega's supervisor could not run round ${round} (${error instanceof Error ? error.message : String(error)})`);
	}
	return result ?? new CommandSubagentRunner().run(input);
}

/**
 * At the start of a night: mark the Tirion rounds that a killed night process left as running.
 * Gives the jobs they belong to, and says so in the night log.
 */
export async function sweepKilled(nightDir: string): Promise<string[]> {
	if (!fixSessionsOn() || !existsSync(join(nightDir, SESSIONS_STORE))) return [];
	try {
		const swept = await supervised(nightDir).supervisor.sweepStaleSessions(KILLED_TEXT);
		await saveList(nightDir);
		const jobs = swept.map((record) => String(record.metadata?.job ?? "")).filter((job) => job !== "");
		if (jobs.length > 0) await appendLog("NightTrace", `Omega's supervisor: ${jobs.length} Tirion run(s) were going when the night was stopped (${jobs.join(", ")}). Each of these jobs carries on in its own Tirion session.`);
		return jobs;
	} catch (error) {
		await appendLog("NightTrace", `Omega's supervisor could not sweep the sessions: ${error instanceof Error ? error.message : String(error)}`);
		return [];
	}
}

/** True when the last Tirion round of this job was cut off by a stop of the night. */
export function wasKilled(nightDir: string, jobId: string): boolean {
	try {
		const own = readSessions(nightDir).filter((session) => session.job === jobId);
		return own.length > 0 && own[own.length - 1].message === KILLED_TEXT;
	} catch {
		return false;
	}
}

/** The prompt of a fix: with the carry-on note in front when the job's last round was cut off. */
export async function carryOnPrompt(nightDir: string, jobId: string, prompt: string): Promise<string> {
	if (!fixSessionsOn() || !wasKilled(nightDir, jobId)) return prompt;
	await appendLog("Fixer", `${jobId}: carries on in its Tirion session ${sessionName(nightDir, jobId)} after the stop`);
	return [CARRY_ON_NOTE, "", prompt].join(LINE_BREAK);
}

/** The check "Omega subagents" of npm run verify: the list can be read and every round names its job and how it ended. */
export function checkSessions(night: string, nightDir: string): Check {
	const name = "Omega subagents";
	try {
		const list = readSessions(nightDir);
		const count = (status: string) => list.filter((session) => session.status === status).length;
		const cutOff = list.filter((session) => session.message === KILLED_TEXT).length;
		const problems = list.filter((session) => !session.job || !session.status || session.round < 1).map((session) => `a round without a job, a number or a status (${session.job || "no job"})`);
		const detail = [`${list.length} Tirion round(s) under Omega's subagent supervisor: ${count("succeeded")} succeeded, ${count("failed")} failed, ${cutOff} of them cut off by a stop of the night`, ...problems.slice(0, 5)].join("; ");
		return { night, name, result: problems.length === 0 ? "PASS" : "FAIL", detail };
	} catch (error) {
		return { night, name, result: "FAIL", detail: `the list of sessions cannot be read: ${error instanceof Error ? error.message : String(error)}` };
	}
}
