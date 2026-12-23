/**
 * npm run verify: check the published nights in runs/ again, with no keys and no network.
 *
 * For every night folder it reads the files the night itself wrote and prints PASS, FAIL or SKIP per check:
 * - Omega's durable task journal, read back through Omega's own FileOmegaDurableTaskJournalStore
 * - Omega's last workflow checkpoint and Omega's trace of the night
 * - the longest stretch without a restart (the 6-hour rule), from the watch log and the trace
 * - the pull-the-plug test: every kill (exit code 137) is followed by a new start
 * - no repeated work: no pull request number is used by two jobs, and no job card repeats a step
 * - every merged job has 3 passing test runs, the guard, a commit and the gate step
 *
 * `npm run verify -- --online` also reads the public SonarQube Cloud quality gate of this repository.
 * The exit code is 1 when a check fails, so a judge or a CI job can rely on it.
 */
import { copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { FileOmegaDurableTaskJournalStore, FileOmegaProofReceiptStore, isOmegaDurableTaskJournalRecord } from "@future-agi/omega-core";
import { RECEIPTS_FILE } from "./receipts.js";
import { JOB_JOURNAL_FILE } from "./job-workflow.js";
import { PAUSES_FILE } from "./pauses.js";
import { checkPauses, missingJobSteps } from "./verify-omega.js";
import { checkJobGraph } from "./verify-graph.js";
import { checkEffects } from "./verify-effects.js";
import { EFFECTS_FILE } from "./effects.js";
import { checkAudit } from "./verify-audit.js";
import { AUDIT_FILE } from "./access.js";
import { checkDrillEval, DRILL_EVAL_FILE } from "./drill-eval.js";
import { verifiedByEvidence, type JobEvidence } from "./evidence.js";
import { checkSpend, SPEND_FILE } from "./spend.js";
import { checkSessions, SESSIONS_FILE } from "./fix-sessions.js";
import { checkDoctor, hasDoctor } from "./tirion-doctor.js";
import { AUDITS_DIR, checkAudits } from "./session-audit.js";
import { POLICY_DIR, checkPolicy } from "./policy-opinion.js";
import { checkMergeAudit, hasMergeAudit } from "./verify-merge-audit.js";
import { checkNoSecrets } from "./redact.js";
import { checkSeal, hasSeal } from "./seal.js";
import { JOB_TRACE_FILE } from "./job-graph.js";

export interface Check {
	night: string;
	name: string;
	result: "PASS" | "FAIL" | "SKIP";
	detail: string;
}

/** The starts and stops of the night process, from runs/<night>-watch.log (both the old and the new wording). */
export interface Watch {
	starts: number[];
	kills: number[];
	finished: boolean;
}

const SIX_HOURS_MS = 6 * 60 * 60 * 1000;
const LINE_BREAK = String.fromCharCode(10);

function readJson<T>(path: string): T | undefined {
	try {
		return JSON.parse(readFileSync(path, "utf8")) as T;
	} catch {
		return undefined;
	}
}

/** The time at the start of a watch-log line: "2026-12-20T23:00:03+05:30 ..." or "2026-12-20 11:33:29 IST ...". */
export function lineTime(line: string): number {
	const words = line.split(" ");
	const stamp = words[2] === "IST" ? `${words[0]}T${words[1]}+05:30` : words[0];
	return Date.parse(stamp);
}

export function parseWatch(text: string): Watch {
	const watch: Watch = { starts: [], kills: [], finished: false };
	for (const line of text.split(LINE_BREAK)) {
		const at = lineTime(line);
		if (Number.isNaN(at)) continue;
		if (line.includes("night process (start ")) watch.starts.push(at);
		else if (line.includes("ended with code 137")) watch.kills.push(at);
		else if (line.includes("finished normally")) watch.finished = true;
	}
	return watch;
}

function hours(ms: number): string {
	const minutes = Math.round(ms / 60000);
	return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")} min`;
}

/** Omega's journal, read with Omega's own store from a copy, so the published file is never touched. */
export async function checkJournal(night: string, nightDir: string): Promise<Check> {
	const name = "Omega journal";
	const file = join(nightDir, "journal.jsonl");
	if (!existsSync(file)) return { night, name, result: "SKIP", detail: "no journal.jsonl" };
	const tmp = mkdtempSync(join(tmpdir(), "nighttrace-verify-"));
	try {
		copyFileSync(file, join(tmp, "journal.jsonl"));
		const records = await new FileOmegaDurableTaskJournalStore(join(tmp, "journal.jsonl")).list();
		const valid = records.filter((r) => isOmegaDurableTaskJournalRecord(r));
		const done = valid.filter((r) => r.status === "succeeded").length;
		const open = valid.filter((r) => r.status === "started").length;
		const ok = records.length > 0 && valid.length === records.length;
		const detail = `${records.length} steps read back by Omega's store: ${done} succeeded, ${open} cut off by a kill, ${records.length - done - open} failed`;
		return { night, name, result: ok ? "PASS" : "FAIL", detail };
	} catch (error) {
		return { night, name, result: "FAIL", detail: `Omega's store could not read it: ${String(error).slice(0, 120)}` };
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
}

interface SavedCheckpoint {
	checkpoint?: { phase?: string; completedNodeIds?: string[] };
}

export function checkCheckpoint(night: string, nightDir: string): Check {
	const name = "Omega checkpoint";
	const saved = readJson<SavedCheckpoint>(join(nightDir, "checkpoint.json"));
	if (!saved) return { night, name, result: "SKIP", detail: "no checkpoint.json" };
	const phase = saved.checkpoint?.phase ?? "";
	const nodes = saved.checkpoint?.completedNodeIds ?? [];
	const ok = phase !== "" && nodes.length > 0;
	return { night, name, result: ok ? "PASS" : "FAIL", detail: `last checkpoint: phase ${phase || "(none)"}, ${nodes.length} finished nodes` };
}

interface TraceEvent {
	kind?: string;
	timestamp?: string;
}

function readTrace(nightDir: string): TraceEvent[] | undefined {
	return readJson<TraceEvent[]>(join(nightDir, "trace.json"));
}

export function checkTrace(night: string, nightDir: string): Check {
	const name = "Omega trace";
	const trace = readTrace(nightDir);
	if (!trace) return { night, name, result: "SKIP", detail: "no trace.json" };
	const count = (kind: string): number => trace.filter((e) => e.kind === kind).length;
	const workflows = count("workflow.started");
	const checkpoints = count("workflow.checkpointed");
	const detail = `${workflows} workflows, ${count("workflow.step.finished")} of ${count("workflow.step.started")} steps finished, ${checkpoints} checkpoints`;
	return { night, name, result: workflows > 0 && checkpoints > 0 ? "PASS" : "FAIL", detail };
}

/** The longest stretch of the night without a restart: from one start to the next, the last one to the last trace event. */
export function checkLength(night: string, nightDir: string, watch: Watch | undefined): Check {
	const name = "6 hours without a restart";
	const trace = readTrace(nightDir) ?? [];
	const times = trace.map((e) => Date.parse(e.timestamp ?? "")).filter((t) => !Number.isNaN(t));
	if (times.length === 0) return { night, name, result: "SKIP", detail: "no trace.json" };
	const first = Math.min(...times);
	const last = Math.max(...times);
	const starts = watch && watch.starts.length > 0 ? watch.starts : [first];
	let longest = 0;
	for (let i = 0; i < starts.length; i++) {
		longest = Math.max(longest, (starts[i + 1] ?? last) - starts[i]);
	}
	const source = watch ? `${starts.length} start(s) in the watch log` : "no watch log, so restarts are not known";
	const detail = `longest stretch ${hours(longest)}; the night's trace covers ${hours(last - first)} (${source})`;
	if (!watch) return { night, name, result: "SKIP", detail };
	return { night, name, result: longest >= SIX_HOURS_MS ? "PASS" : "FAIL", detail };
}

export function checkPlug(night: string, watch: Watch | undefined): Check {
	const name = "pull the plug";
	if (!watch || watch.kills.length === 0) return { night, name, result: "SKIP", detail: "no kill in the watch log" };
	const waits: number[] = [];
	for (const kill of watch.kills) {
		const next = watch.starts.find((s) => s >= kill);
		if (next === undefined) return { night, name, result: "FAIL", detail: "a kill was not followed by a new start" };
		waits.push(Math.round((next - kill) / 1000));
	}
	const detail = `${watch.kills.length} kill(s) with exit code 137, started again after ${waits.join(" s and ")} s`;
	return { night, name, result: Math.max(...waits) <= 120 ? "PASS" : "FAIL", detail };
}

interface JobCard {
	id?: string;
	status?: string;
	steps?: string[];
	prNumber?: number;
	commitHash?: string;
	evidence?: JobEvidence;
	guardDetails?: string;
	testResults?: { passed?: boolean }[];
}

function readCards(nightDir: string): JobCard[] {
	const dir = join(nightDir, "jobs");
	if (!existsSync(dir)) return [];
	const cards: JobCard[] = [];
	for (const file of readdirSync(dir)) {
		if (!file.endsWith(".job.json")) continue;
		const card = readJson<JobCard>(join(dir, file));
		if (card) cards.push(card);
	}
	return cards;
}

export function checkNoRepeats(night: string, nightDir: string): Check {
	const name = "no repeated work";
	const cards = readCards(nightDir);
	if (cards.length === 0) return { night, name, result: "SKIP", detail: "no job cards" };
	const prs = cards.map((c) => c.prNumber).filter((n) => n !== undefined);
	const twice = cards.filter((c) => new Set(c.steps ?? []).size !== (c.steps ?? []).length).map((c) => c.id);
	const ok = new Set(prs).size === prs.length && twice.length === 0;
	const detail = ok
		? `${cards.length} jobs, ${prs.length} pull requests, each opened once; no job card repeats a step`
		: `${prs.length - new Set(prs).size} pull request number(s) used twice; jobs with a repeated step: ${twice.join(", ") || "none"}`;
	return { night, name, result: ok ? "PASS" : "FAIL", detail };
}

/** The commit a merged job stands for: the one its fix step saved, or, when a restart cut that step, the one in the Checker's full evidence. */
function mergedCommit(card: JobCard): string {
	return card.commitHash || (verifiedByEvidence(card.evidence) ? card.evidence?.sha : "") || "";
}

function hasEvidence(card: JobCard): boolean {
	const runs = card.testResults ?? [];
	return runs.length >= 3 && runs.every((r) => r.passed === true)
		&& (card.steps ?? []).includes("gate")
		&& card.guardDetails === "all checks passed"
		&& mergedCommit(card).length === 40;
}

export function checkMerges(night: string, nightDir: string): Check {
	const name = "merge evidence";
	const merged = readCards(nightDir).filter((c) => c.status === "merged");
	if (merged.length === 0) return { night, name, result: "SKIP", detail: "no merged job in this night's job cards" };
	const missing = merged.filter((c) => !hasEvidence(c)).map((c) => c.id);
	const detail = missing.length === 0
		? `${merged.length} merged job(s), each with 3 passing test runs, the guard, a commit and the gate step`
		: `merged without full evidence: ${missing.join(", ")}`;
	return { night, name, result: missing.length === 0 ? "PASS" : "FAIL", detail };
}

/** The job a receipt is about. */
function receiptJobId(receipt: unknown): string {
	return (receipt as { subject?: { id?: string } }).subject?.id ?? "";
}

/**
 * Omega's proof receipts of the night, read back through Omega's own store from a copy.
 * The store refuses a record that was changed after it was made, so a changed receipt fails this check.
 */
export async function checkReceipts(night: string, nightDir: string): Promise<Check> {
	const name = "Omega proof receipts";
	const tmp = mkdtempSync(join(tmpdir(), "nighttrace-verify-"));
	try {
		copyFileSync(join(nightDir, RECEIPTS_FILE), join(tmp, RECEIPTS_FILE));
		const records = await new FileOmegaProofReceiptStore(join(tmp, RECEIPTS_FILE)).list();
		const count = (status: string): number => records.filter((r) => r.status === status).length;
		const withReceipt = new Set(records.filter((r) => r.tags.includes("merged")).map((r) => receiptJobId(r.receipt)));
		const missing = readCards(nightDir).filter((c) => c.status === "merged" && !withReceipt.has(c.id ?? "")).map((c) => c.id);
		if (missing.length > 0) return { night, name, result: "FAIL", detail: `merged without a receipt: ${missing.join(", ")}` };
		const detail = `${records.length} receipt(s) read back by Omega's store, none changed since it was made: ${count("passed")} passed, ${count("warning")} warning, ${count("failed")} failed; every merged job has one`;
		return { night, name, result: "PASS", detail };
	} catch (error) {
		return { night, name, result: "FAIL", detail: `Omega's store refuses the file: ${error instanceof Error ? error.message : String(error)}` };
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
}

/** The journal of the job workflows, read back through Omega's own store from a copy: one record for every step of every job. */
export async function checkJobJournal(night: string, nightDir: string): Promise<Check> {
	const name = "Omega job workflows";
	const tmp = mkdtempSync(join(tmpdir(), "nighttrace-verify-"));
	try {
		copyFileSync(join(nightDir, JOB_JOURNAL_FILE), join(tmp, JOB_JOURNAL_FILE));
		const records = await new FileOmegaDurableTaskJournalStore(join(tmp, JOB_JOURNAL_FILE)).list();
		const valid = records.filter((r) => isOmegaDurableTaskJournalRecord(r));
		const runs = new Set(valid.map((r) => r.taskId)).size;
		const done = valid.filter((r) => r.status === "succeeded").length;
		const stopped = valid.filter((r) => r.status === "failed").length;
		// Expected against recorded: every step the night's state says is done must have a record (src/verify-omega.ts)
		const missing = missingJobSteps(night, nightDir, valid);
		const steps = missing.length === 0 ? "every job step that the saved state says is done has a record" : `no record for ${missing.length} done job step(s): ${missing.slice(0, 5).join(", ")}`;
		const detail = `${runs} job workflow run(s), ${valid.length} job step(s) read back by Omega's store: ${done} finished, ${stopped} where a job stopped, ${valid.length - done - stopped} cut off by a kill; ${steps}`;
		return { night, name, result: valid.length > 0 && valid.length === records.length && missing.length === 0 ? "PASS" : "FAIL", detail };
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
}

/** Every check for one night folder. Nights from before 22 Dec have no receipts file and no job journal, and so no check for them. */
export async function verifyNight(runsDir: string, night: string): Promise<Check[]> {
	const nightDir = join(runsDir, night);
	const watchFile = join(runsDir, `${night}-watch.log`);
	const watch = existsSync(watchFile) ? parseWatch(readFileSync(watchFile, "utf8")) : undefined;
	return [
		await checkJournal(night, nightDir),
		checkCheckpoint(night, nightDir),
		checkTrace(night, nightDir),
		checkLength(night, nightDir, watch),
		checkNoSecrets(night, nightDir),
		...(hasSeal(nightDir) ? [checkSeal(night, nightDir)] : []),
		checkPlug(night, watch),
		checkNoRepeats(night, nightDir),
		checkMerges(night, nightDir),
		...(existsSync(join(nightDir, JOB_TRACE_FILE)) && existsSync(join(nightDir, JOB_JOURNAL_FILE)) ? [checkJobGraph(night, nightDir)] : []),
		...(existsSync(join(nightDir, RECEIPTS_FILE)) ? [await checkReceipts(night, nightDir)] : []),
		...(existsSync(join(nightDir, JOB_JOURNAL_FILE)) ? [await checkJobJournal(night, nightDir)] : []),
		...(existsSync(join(nightDir, PAUSES_FILE)) ? [checkPauses(night, nightDir)] : []),
		...(existsSync(join(nightDir, EFFECTS_FILE)) ? [checkEffects(night, nightDir)] : []),
		...(existsSync(join(nightDir, AUDIT_FILE)) ? [checkAudit(night, nightDir)] : []),
		...(existsSync(join(nightDir, DRILL_EVAL_FILE)) ? [checkDrillEval(night, nightDir)] : []),
		...(existsSync(join(nightDir, SPEND_FILE)) ? [checkSpend(night, nightDir)] : []),
		...(existsSync(join(nightDir, SESSIONS_FILE)) ? [checkSessions(night, nightDir)] : []),
		...(hasDoctor(nightDir) ? [checkDoctor(night, nightDir)] : []),
		...(existsSync(join(nightDir, AUDITS_DIR)) ? [checkAudits(night, nightDir)] : []),
		...(existsSync(join(nightDir, POLICY_DIR)) ? [checkPolicy(night, nightDir)] : []),
		...(hasMergeAudit(nightDir) ? [checkMergeAudit(night, nightDir)] : []),
	];
}

/** The night folders in runs/: every folder that holds an Omega checkpoint. */
export function findNights(runsDir: string): string[] {
	if (!existsSync(runsDir)) return [];
	return readdirSync(runsDir).filter((name) => existsSync(join(runsDir, name, "checkpoint.json"))).sort((a, b) => a.localeCompare(b));
}

/** This repository's public quality gate on SonarQube Cloud; needs no key. */
export async function checkGate(projectKey: string, fetchFn: typeof fetch = fetch): Promise<Check> {
	const night = "main";
	const name = "SonarQube gate";
	try {
		const url = `https://sonarcloud.io/api/qualitygates/project_status?projectKey=${encodeURIComponent(projectKey)}`;
		const resp = await fetchFn(url, { signal: AbortSignal.timeout(15_000) });
		if (!resp.ok) return { night, name, result: "FAIL", detail: `SonarQube Cloud answered ${resp.status}` };
		const data = (await resp.json()) as { projectStatus?: { status?: string } };
		const status = data.projectStatus?.status ?? "NONE";
		return { night, name, result: status === "OK" ? "PASS" : "FAIL", detail: `quality gate ${status} for ${projectKey}` };
	} catch (error) {
		return { night, name, result: "FAIL", detail: `SonarQube Cloud could not be asked: ${String(error).slice(0, 80)}` };
	}
}

export function formatChecks(checks: Check[]): string[] {
	const lines = checks.map((c) => `${c.result}  ${c.night.padEnd(8)} ${c.name.padEnd(26)} ${c.detail}`);
	const count = (result: string): number => checks.filter((c) => c.result === result).length;
	lines.push("", `${count("PASS")} passed, ${count("FAIL")} failed, ${count("SKIP")} skipped (a skipped check had nothing to check)`);
	return lines;
}

export async function verifyAll(runsDir: string, online: boolean, projectKey = "vitatAkhil_nightcrew"): Promise<Check[]> {
	const checks: Check[] = [];
	for (const night of findNights(runsDir)) {
		checks.push(...(await verifyNight(runsDir, night)));
	}
	if (online) checks.push(await checkGate(projectKey));
	return checks;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const args = process.argv.slice(2);
	const runsDir = args.find((a) => !a.startsWith("--")) ?? "runs";
	const checks = await verifyAll(runsDir, args.includes("--online"));
	for (const line of formatChecks(checks)) console.log(line);
	if (checks.length === 0) console.log(`no nights found in ${runsDir}`);
	process.exitCode = checks.some((c) => c.result === "FAIL") || checks.length === 0 ? 1 : 0;
}
