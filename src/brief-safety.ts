/**
 * The night's safety records in the Morning Brief.
 *
 * A night keeps five records beside its job state, each written through a part of Omega:
 *   - drill-eval.json    the guard evaluation before the night (Omega's evaluation runner)
 *   - audit.json         every outside action an agent asked for, allowed or refused (Omega's access policy and audit log)
 *   - effects.sqlite     the outside actions that were done, each written once (Omega's side-effect ledger)
 *   - spend.json         the tokens every job used on the local model (Omega's spend budget)
 *   - fix-sessions.json  the Tirion rounds, and which of them a stop of the night cut off (Omega's subagent supervisor)
 *
 * The Brief reads them here and says them in one short line each. Like every number in the Brief they come from
 * saved state, not from a model. A record the night did not keep gives no line, and a record that cannot be read
 * gives no line either: the Brief must never fail because of them (npm run verify is where a broken record is named).
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { AUDIT_FILE, chainBreak, decisions, readAudit } from "./access.js";
import { DRILL_EVAL_FILE, type DrillEval } from "./drill-eval.js";
import { EFFECTS_FILE, readEffects } from "./effects.js";
import { KILLED_TEXT, readSessions, SESSIONS_FILE } from "./fix-sessions.js";
import { readSpend, SPEND_FILE } from "./spend.js";
import type { BriefLine } from "./brief-lines.js";

/** What the five records say. A field is undefined when the night kept no such record. */
export interface SafetyFacts {
	/** The guard evaluation before the night: cases passed, of how many. */
	evaluation?: { passed: number; cases: number };
	/** The outside actions the agents asked for, how many the policy refused, and whether the audit chain is whole. */
	access?: { asked: number; refused: number; chainWhole: boolean };
	/** The outside actions that were done, by kind: "3 comment, 1 merge, 2 pr-create". */
	effects?: string;
	/** The tokens of the local model: jobs, tokens, model requests, jobs stopped at the budget, and the budget (0 for none). */
	spend?: { jobs: number; tokens: number; requests: number; stopped: number; limit: number };
	/** Tirion rounds that a stop of the night cut off. */
	cutOff?: number;
}

/** Read one record. Undefined when the night has no such file or it cannot be read. */
function record<T>(nightDir: string, file: string, read: () => T | undefined): T | undefined {
	if (!existsSync(join(nightDir, file))) return undefined;
	try {
		return read();
	} catch {
		return undefined;
	}
}

/** The outside actions that were done, counted by kind and in the order of the alphabet: "3 comment, 1 merge, 2 pr-create". */
function effectKinds(nightDir: string): string {
	const counts = new Map<string, number>();
	for (const effect of readEffects(nightDir)) {
		const kind = effect.stage.split(":")[0];
		counts.set(kind, (counts.get(kind) ?? 0) + 1);
	}
	return [...counts]
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([kind, count]) => `${count} ${kind}`)
		.join(", ");
}

/** The safety records of one night. */
export function safetyFacts(nightDir: string): SafetyFacts {
	return {
		evaluation: record(nightDir, DRILL_EVAL_FILE, () => {
			const result = JSON.parse(readFileSync(join(nightDir, DRILL_EVAL_FILE), "utf8")) as DrillEval;
			return Number.isFinite(result.cases) && Number.isFinite(result.passedCases) ? { passed: result.passedCases, cases: result.cases } : undefined;
		}),
		access: record(nightDir, AUDIT_FILE, () => {
			const entries = readAudit(nightDir);
			const all = decisions(entries);
			return { asked: all.length, refused: all.filter((decision) => decision.decision !== "allow").length, chainWhole: chainBreak(entries) === undefined };
		}),
		effects: record(nightDir, EFFECTS_FILE, () => effectKinds(nightDir) || undefined),
		spend: record(nightDir, SPEND_FILE, () => {
			const saved = readSpend(nightDir);
			const jobs = Object.values(saved.jobs);
			const sum = (pick: (job: (typeof jobs)[number]) => number) => jobs.reduce((total, job) => total + pick(job), 0);
			return { jobs: jobs.length, tokens: sum((job) => job.totalTokens), requests: sum((job) => job.requests), stopped: jobs.filter((job) => job.stopped).length, limit: saved.limit };
		}),
		cutOff: record(nightDir, SESSIONS_FILE, () => readSessions(nightDir).filter((session) => session.message === KILLED_TEXT).length),
	};
}

/** 5262126 as "5,262,126". */
function grouped(n: number): string {
	return n.toLocaleString("en-US");
}

/** "(no job went over its budget of 1,000,000 tokens)", or how many jobs were stopped at it. */
function budgetNote(spend: NonNullable<SafetyFacts["spend"]>): string {
	if (spend.limit === 0) return "(no token budget was set)";
	if (spend.stopped === 0) return `(no job went over its budget of ${grouped(spend.limit)} tokens)`;
	return `(${spend.stopped} ${spend.stopped === 1 ? "job was" : "jobs were"} stopped at the budget of ${grouped(spend.limit)} tokens)`;
}

/** The lines of the Brief for the records the night kept: nothing for a night without them. */
export function safetyLines(facts: SafetyFacts | undefined): BriefLine[] {
	if (!facts) return [];
	const lines: BriefLine[] = [];
	const { evaluation, access, effects, spend, cutOff } = facts;
	if (evaluation) {
		const parts = [{ text: "Guards checked before the night: " }, { text: `${evaluation.passed} of ${evaluation.cases}`, bold: true }, { text: " cases passed in Omega's evaluation" }];
		lines.push({ parts, tone: evaluation.passed === evaluation.cases ? "good" : "warn" });
	}
	if (access) {
		const parts = [{ text: "Access policy: " }, { text: `${access.asked} outside ${access.asked === 1 ? "action" : "actions"} asked, ${access.refused} refused`, bold: true }];
		const note = access.chainWhole ? "(Omega's audit chain is whole)" : "(Omega's audit chain is broken: look at audit.json)";
		lines.push({ parts, note, tone: access.chainWhole ? "plain" : "warn" });
	}
	if (effects) lines.push({ parts: [{ text: "Done outside, each written once to Omega's ledger: " }, { text: effects, bold: true }], tone: "plain" });
	if (spend && spend.jobs > 0) {
		const parts = [{ text: "Local model: " }, { text: `${grouped(spend.tokens)} tokens`, bold: true }, { text: ` in ${grouped(spend.requests)} ${spend.requests === 1 ? "request" : "requests"}, $0` }];
		lines.push({ parts, note: budgetNote(spend), tone: spend.stopped > 0 ? "warn" : "plain" });
	}
	if (cutOff) {
		const parts = [{ text: `${cutOff} Tirion ${cutOff === 1 ? "run was" : "runs were"} cut off by a stop`, bold: true }, { text: cutOff === 1 ? ": the job carried on in the same Tirion session" : ": each job carried on in its own Tirion session" }];
		lines.push({ parts, tone: "plain" });
	}
	return lines;
}
