/**
 * The outside actions of a night, each written once to Omega's side-effect ledger (runs/<night>/effects.sqlite).
 *
 * An outside action is something NightTrace does on GitHub that a restart must not do twice or lose track of:
 * opening a pull request, a comment on it, a merge. The ledger is Omega's createSqliteSideEffectLedger: one row per
 * (night, job, stage), written with an atomic insert, so a second write of the same action is refused, also after
 * a kill of the process.
 *
 *   - once():         for an action that must not repeat (a comment). The claim is written first, then the action runs.
 *                     After a restart the claim is found, the action is not run again, and the night log says so.
 *   - recordEffect(): for an action GitHub itself does only once (a pull request for a branch, a merge of one commit).
 *                     It is written after the action went through, so the ledger lists what the night did outside.
 *
 * effects.json is the same list as plain text, written after every new row, for a person to read.
 * When the ledger cannot be opened, the action still runs: the ledger never stops a night.
 */
import { createSqliteSideEffectLedger } from "@future-agi/omega-core";
import { createHash } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { appendLog } from "./log.js";

export const EFFECTS_FILE = "effects.sqlite";
export const EFFECTS_LIST = "effects.json";

/** What an outside action carries: small facts such as the pull request number and the commit. */
export type EffectFacts = Record<string, string | number>;

/** One outside action as the ledger holds it. */
export interface Effect {
	job: string;
	stage: string;
	at: string;
	facts: EffectFacts;
}

function readFacts(text: string): EffectFacts {
	try {
		return JSON.parse(text) as EffectFacts;
	} catch {
		return {};
	}
}

/** The outside actions of the night, in the order they were written. An empty list without a ledger. */
export function readEffects(nightDir: string): Effect[] {
	if (!existsSync(join(nightDir, EFFECTS_FILE))) return [];
	const ledger = createSqliteSideEffectLedger({ databasePath: join(nightDir, EFFECTS_FILE) });
	try {
		return ledger
			.list(basename(nightDir))
			.map((row) => ({ job: row.workItemId, stage: row.stage, at: row.committedAt, facts: readFacts(row.payloadJson) }))
			.sort((a, b) => a.at.localeCompare(b.at));
	} finally {
		ledger.close();
	}
}

/**
 * Write the action to the ledger. True when this is its first write: the caller may act.
 * False when the ledger already holds it. True as well when the ledger cannot be opened.
 */
export function claimEffect(nightDir: string, job: string, stage: string, facts: EffectFacts): boolean {
	let first = true;
	try {
		const ledger = createSqliteSideEffectLedger({ databasePath: join(nightDir, EFFECTS_FILE) });
		try {
			const resultHash = createHash("sha256").update(JSON.stringify(facts)).digest("hex");
			first = ledger.commitOnce({ societyId: basename(nightDir), workItemId: job, stage, leaseId: String(process.pid), workerPid: process.pid, resultHash, payload: facts }).committed;
		} finally {
			ledger.close();
		}
		if (first) writeFileSync(join(nightDir, EFFECTS_LIST), JSON.stringify(readEffects(nightDir), null, 2));
	} catch {
		return true;
	}
	return first;
}

/** Write down an outside action that went through. A second write of the same action changes nothing. */
export function recordEffect(nightDir: string, job: string, stage: string, facts: EffectFacts): void {
	claimEffect(nightDir, job, stage, facts);
}

/** Run an outside action at most once for (job, stage). Returns false, and says so in the night log, when it was done before. */
export async function once(nightDir: string, job: string, stage: string, facts: EffectFacts, act: () => Promise<unknown>): Promise<boolean> {
	if (!claimEffect(nightDir, job, stage, facts)) {
		await appendLog("NightTrace", `${job}: ${stage} was done before a restart, not done again (Omega side-effect ledger)`);
		return false;
	}
	await act();
	return true;
}

/** How many actions of each kind the list holds, for example "2 pr-create, 3 comment, 1 merge". */
export function effectsSummary(effects: Effect[]): string {
	const counts = new Map<string, number>();
	for (const effect of effects) {
		const kind = effect.stage.split(":")[0];
		counts.set(kind, (counts.get(kind) ?? 0) + 1);
	}
	return [...counts].map(([kind, count]) => `${count} ${kind}`).join(", ");
}
