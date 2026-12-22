/**
 * Tirion's own audit of every fix session.
 *
 * When the Fixer's Tirion says a fix is done, NightTrace asks Tirion for its record of that session:
 * "tirion sessions export <session> --json --incident-analysis". Tirion answers from its own ledger, with no model
 * call: every tool call of the session, how each ended, and an incident analysis that lists critical and high
 * findings (a runaway loop of the same call, an effect outside what the session was allowed).
 *
 * A session with a critical finding does not become a pull request: the job stops there, before its tests run.
 * What is kept is small: runs/<night>/audits/<job>.json holds the counts and the findings, not the conversation.
 * Tirion's bundle itself (about a megabyte for one fix) is read and removed.
 *
 * The audit is one more check, not the only one. When Tirion is not there, the export fails or its answer cannot be
 * read, the night log says so and the job goes on. NIGHT_SESSION_AUDIT=off leaves the audit out.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appendLog } from "./log.js";
import { runCommand, type RunResult } from "./run.js";
import { findTirion } from "./tools.js";
import type { Check } from "./verify.js";

/** The folder of a night that holds one audit per job. */
export const AUDITS_DIR = "audits";

const EXPORT_TIMEOUT_MS = 120000;
const LINE_BREAK = String.fromCharCode(10);

/** Runs a program in a folder. The night passes runCommand; a test passes its own. */
export type AuditRun = (prog: string, args: string[], opts: { cwd: string; timeout: number }) => Promise<RunResult>;

/** What is kept of Tirion's record of one fix session. */
export interface SessionAudit {
	session: string;
	events: number;
	toolCalls: number;
	toolErrors: number;
	toolDenials: number;
	/** Tool calls by kind, as Tirion groups them: shell, file, external and so on. */
	buckets: { key: string; calls: number; seconds: number }[];
	critical: number;
	high: number;
	/** Tirion's findings in words, at most ten. */
	findings: string[];
	/** Whether Tirion's own redaction of the record was complete. */
	redaction: string;
}

/** On unless NIGHT_SESSION_AUDIT is off. */
export function auditOn(setting: string | undefined = process.env.NIGHT_SESSION_AUDIT): boolean {
	return (setting ?? "on").trim().toLowerCase() !== "off";
}

/** The arguments of the export: this session, as JSON, with the incident analysis, into this file. */
export function exportArgs(session: string, file: string): string[] {
	return ["sessions", "export", session, "--json", "--incident-analysis", "--output", file];
}

const number = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : 0);

/** One finding in words: its severity and what Tirion calls it. */
function findingText(finding: unknown): string {
	if (typeof finding !== "object" || finding === null) return String(finding);
	const fields = finding as Record<string, unknown>;
	const what = fields.summary ?? fields.title ?? fields.kind ?? fields.id ?? "a finding";
	return fields.severity ? `${String(fields.severity)}: ${String(what)}` : String(what);
}

/** Tirion's bundle as the small audit, or undefined when it cannot be read or has no incident analysis. */
export function readBundle(text: string): SessionAudit | undefined {
	try {
		const bundle = JSON.parse(text) as {
			metadata?: { session_id?: string };
			events?: unknown[];
			performance?: { metrics?: Record<string, unknown>; tool_buckets?: { key?: string; calls?: number; duration_ms?: number }[] };
			incident_analysis?: { critical_findings?: number; high_findings?: number; findings?: unknown[] };
			redaction?: { status?: string };
		};
		const incidents = bundle.incident_analysis;
		if (!incidents) return undefined;
		const metrics = bundle.performance?.metrics ?? {};
		return {
			session: String(bundle.metadata?.session_id ?? ""),
			events: Array.isArray(bundle.events) ? bundle.events.length : 0,
			toolCalls: number(metrics.tool_calls),
			toolErrors: number(metrics.tool_errors),
			toolDenials: number(metrics.tool_denials),
			buckets: (bundle.performance?.tool_buckets ?? []).filter((bucket) => number(bucket.calls) > 0).map((bucket) => ({ key: String(bucket.key ?? ""), calls: number(bucket.calls), seconds: Math.round(number(bucket.duration_ms) / 1000) })),
			critical: number(incidents.critical_findings),
			high: number(incidents.high_findings),
			findings: (incidents.findings ?? []).slice(0, 10).map(findingText),
			redaction: String(bundle.redaction?.status ?? ""),
		};
	} catch {
		return undefined;
	}
}

/** One short line for the night log. */
export function auditSummary(audit: SessionAudit): string {
	return `${audit.toolCalls} tool calls, ${audit.toolErrors} with an error, ${audit.toolDenials} denied; ${audit.critical} critical and ${audit.high} high findings`;
}

/**
 * Ask Tirion for its record of the session that made this job's fix, and keep the audit.
 * Gives the reason the job must stop (a critical finding), or undefined.
 */
export async function auditFix(nightDir: string, jobId: string, target: string, session: string | undefined, run: AuditRun = runCommand, tirion: string | undefined = findTirion()): Promise<string | undefined> {
	if (!auditOn() || !tirion || !session) return undefined;
	const dir = join(nightDir, AUDITS_DIR);
	mkdirSync(dir, { recursive: true });
	const bundleFile = join(dir, `${jobId}.bundle.tmp`);
	let audit: SessionAudit | undefined;
	try {
		const result = await run(tirion, exportArgs(session, bundleFile), { cwd: target, timeout: EXPORT_TIMEOUT_MS });
		audit = existsSync(bundleFile) ? readBundle(readFileSync(bundleFile, "utf8")) : undefined;
		if (!audit) await appendLog("Fixer", `${jobId}: Tirion's audit of the fix session could not be read (exit code ${result.exitCode})`);
	} finally {
		// Tirion's bundle holds the whole conversation; only the small audit is kept
		rmSync(bundleFile, { force: true });
		rmSync(`${bundleFile}.atif`, { recursive: true, force: true });
	}
	if (!audit) return undefined;
	writeFileSync(join(dir, `${jobId}.json`), JSON.stringify(audit, null, 2) + LINE_BREAK);
	await appendLog("Fixer", `${jobId}: Tirion's audit of the fix session: ${auditSummary(audit)}`);
	if (audit.critical === 0) return undefined;
	const first = audit.findings[0] ? `: ${audit.findings[0]}` : "";
	return `guard: Tirion's own audit of the fix session has ${audit.critical} critical finding(s)${first}`;
}

/** The audits a night kept, by job. An audit that cannot be read is left out here and named by the check. */
export function readAudits(nightDir: string): { job: string; audit: SessionAudit | undefined }[] {
	const dir = join(nightDir, AUDITS_DIR);
	if (!existsSync(dir)) return [];
	return readdirSync(dir)
		.filter((file) => file.endsWith(".json"))
		.sort((a, b) => a.localeCompare(b))
		.map((file) => {
			const job = file.slice(0, -".json".length);
			try {
				return { job, audit: JSON.parse(readFileSync(join(dir, file), "utf8")) as SessionAudit };
			} catch {
				return { job, audit: undefined };
			}
		});
}

/** The check "Tirion audits" of npm run verify: every kept audit can be read and names its session. */
export function checkAudits(night: string, nightDir: string): Check {
	const name = "Tirion audits";
	const all = readAudits(nightDir);
	const bad = all.filter((entry) => !entry.audit?.session).map((entry) => `${entry.job}: the audit cannot be read or names no session`);
	const good = all.flatMap((entry) => (entry.audit ? [entry.audit] : []));
	const sum = (pick: (audit: SessionAudit) => number) => good.reduce((total, audit) => total + number(pick(audit)), 0);
	const detail = [`${all.length} fix session(s) audited by Tirion: ${sum((audit) => audit.toolCalls)} tool calls, ${sum((audit) => audit.critical)} critical and ${sum((audit) => audit.high)} high findings`, ...bad.slice(0, 5)].join("; ");
	return { night, name, result: bad.length === 0 ? "PASS" : "FAIL", detail };
}
