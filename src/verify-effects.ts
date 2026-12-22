/**
 * npm run verify's check of the outside actions: Omega's side-effect ledger (effects.sqlite) against the job cards.
 *
 *   - the ledger can be read, and every row names a job and a stage
 *   - no (job, stage) is there twice
 *   - a job whose card says merged has its merge in the ledger
 *
 * The check runs only for a night that has a ledger.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { effectsSummary, readEffects, type Effect } from "./effects.js";
import type { Check } from "./verify.js";

/** The ids of the jobs whose card says merged. */
export function mergedJobs(nightDir: string): string[] {
	const jobs = join(nightDir, "jobs");
	if (!existsSync(jobs)) return [];
	const merged: string[] = [];
	for (const file of readdirSync(jobs).filter((name) => name.endsWith(".job.json"))) {
		try {
			const card = JSON.parse(readFileSync(join(jobs, file), "utf8")) as { id?: string; status?: string };
			if (card.id && card.status === "merged") merged.push(card.id);
		} catch {
			// a card that cannot be read is another check's finding
		}
	}
	return merged;
}

/** What is wrong with the ledger's rows, in words. */
export function effectProblems(effects: Effect[], merged: string[]): string[] {
	const problems: string[] = [];
	const seen = new Set<string>();
	for (const effect of effects) {
		const key = `${effect.job} ${effect.stage}`;
		if (!effect.job || !effect.stage) problems.push("a row without a job or a stage");
		if (seen.has(key)) problems.push(`${key} is there twice`);
		seen.add(key);
	}
	for (const job of merged) {
		if (!seen.has(`${job} merge`)) problems.push(`${job} is merged on its card, and the ledger has no merge for it`);
	}
	return problems;
}

/** The check "Omega effects". */
export function checkEffects(night: string, nightDir: string): Check {
	let effects: Effect[];
	try {
		effects = readEffects(nightDir);
	} catch (error) {
		return { night, name: "Omega effects", result: "FAIL", detail: `the side-effect ledger cannot be read: ${error instanceof Error ? error.message : String(error)}` };
	}
	const merged = mergedJobs(nightDir);
	const problems = effectProblems(effects, merged);
	const detail = [
		`${effects.length} outside action(s), each written once to Omega's side-effect ledger${effects.length > 0 ? `: ${effectsSummary(effects)}` : ""}`,
		`${merged.length} merged job(s), each with its merge in the ledger`,
		...problems.slice(0, 5),
	].join("; ");
	return { night, name: "Omega effects", result: problems.length === 0 ? "PASS" : "FAIL", detail };
}