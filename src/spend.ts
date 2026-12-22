/**
 * A token budget for each job, counted and judged with Omega's spend budget.
 *
 * Tirion writes into its result file how many tokens a round used. After every round of the Fixer the night adds
 * them to the job's spend with Omega's accrueSpend and asks Omega's evaluateSpendBudget whether the job is still
 * inside its budget. A job that went over gets no further round: it gives up, and the model is free for the next job.
 *
 * Why 1,000,000 tokens: in nights 3 and 4 no job that was merged used more than 635,192 tokens, and the three
 * largest jobs, with 1.4 to 2.1 million tokens, all gave up in the end. NIGHT_JOB_TOKENS sets another budget;
 * off or 0 only counts.
 *
 * The spend of every job is kept in runs/<night>/spend.json, so a night that starts again after a kill goes on
 * counting where it stopped. The model is local: the price is 0, and the budget is about time on the one GPU.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { accrueSpend, evaluateSpendBudget, ZERO_SPEND } from "@future-agi/omega-core";
import { appendLog } from "./log.js";
import type { Check } from "./verify.js";

/** The spend of a night's jobs, in the night's folder. */
export const SPEND_FILE = "spend.json";

/** The budget of one job, in tokens, unless NIGHT_JOB_TOKENS says otherwise. */
export const JOB_TOKEN_BUDGET = 1000000;

const LINE_BREAK = String.fromCharCode(10);
const NO_ESTIMATE = { inputTokens: 0, reservedOutputTokens: 0, totalTokens: 0 };

/** What one job has used so far. */
export interface JobSpend {
	inputTokens: number;
	outputTokens: number;
	totalTokens: number;
	rounds: number;
	requests: number;
	stopped: boolean;
}

/** The file: the budget the night ran with (0 for none) and one entry per job. */
export interface NightSpend {
	limit: number;
	jobs: Record<string, JobSpend>;
}

/** What one round used, as Tirion's result file says. */
export interface RoundUsage {
	inputTokens: number;
	outputTokens: number;
	requests: number;
}

/** The budget in tokens. 0 means: count only. */
export function tokenBudget(setting: string | undefined = process.env.NIGHT_JOB_TOKENS): number {
	const text = (setting ?? "").trim().toLowerCase();
	if (text === "") return JOB_TOKEN_BUDGET;
	const value = Number(text);
	return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

/** The tokens and model requests of one round. Zeros when the result file is missing or cannot be read. */
export function roundUsage(resultFile: string): RoundUsage {
	try {
		const turn = (JSON.parse(readFileSync(resultFile, "utf8")) as { usage?: { turn?: { input_tokens?: number; output_tokens?: number; provider_request_attempts?: number } } }).usage?.turn;
		return { inputTokens: turn?.input_tokens ?? 0, outputTokens: turn?.output_tokens ?? 0, requests: turn?.provider_request_attempts ?? 0 };
	} catch {
		return { inputTokens: 0, outputTokens: 0, requests: 0 };
	}
}

/** The saved spend of a night. An empty one when there is no file yet. */
export function readSpend(nightDir: string): NightSpend {
	const file = join(nightDir, SPEND_FILE);
	if (!existsSync(file)) return { limit: tokenBudget(), jobs: {} };
	return JSON.parse(readFileSync(file, "utf8")) as NightSpend;
}

/** One more round of a job: the new spend by Omega's accrueSpend, and Omega's reason when the job is over the budget. */
export function addRound(before: JobSpend | undefined, usage: RoundUsage, model: string, limit: number): { spend: JobSpend; over?: string } {
	const spent = accrueSpend(before ? { ...ZERO_SPEND, inputTokens: before.inputTokens, outputTokens: before.outputTokens, totalTokens: before.totalTokens } : ZERO_SPEND, usage, model);
	const decision = limit > 0 ? evaluateSpendBudget({ policy: { maxRunTokens: limit, mode: "block" }, spent, estimate: NO_ESTIMATE }) : { status: "ok" as const };
	const over = decision.status === "block" ? `over the job's token budget: ${spent.totalTokens} of ${limit} tokens (Omega spend budget)` : undefined;
	const spend = {
		inputTokens: spent.inputTokens,
		outputTokens: spent.outputTokens,
		totalTokens: spent.totalTokens,
		rounds: (before?.rounds ?? 0) + 1,
		requests: (before?.requests ?? 0) + usage.requests,
		stopped: over !== undefined,
	};
	return { spend, over };
}

/**
 * Count one finished round of a job and save it. Gives the reason the job gets no further round, or undefined.
 * A spend file that cannot be read or written never stops a job: the night log says so.
 */
export async function chargeRound(nightDir: string, jobId: string, resultFile: string, model: string): Promise<string | undefined> {
	try {
		const night = readSpend(nightDir);
		const limit = tokenBudget();
		const { spend, over } = addRound(night.jobs[jobId], roundUsage(resultFile), model, limit);
		writeFileSync(join(nightDir, SPEND_FILE), JSON.stringify({ limit, jobs: { ...night.jobs, [jobId]: spend } }, null, 2) + LINE_BREAK);
		if (over) await appendLog("Fixer", `${jobId}: ${over}, so no further round`);
		return over;
	} catch (error) {
		await appendLog("NightTrace", `the spend of ${jobId} could not be saved: ${error instanceof Error ? error.message : String(error)}`);
		return undefined;
	}
}

/** The totals of a night in one line. */
export function spendSummary(night: NightSpend): string {
	const jobs = Object.values(night.jobs);
	const sum = (pick: (job: JobSpend) => number) => jobs.reduce((total, job) => total + pick(job), 0);
	return `${jobs.length} job(s) used ${sum((job) => job.totalTokens)} tokens of the local model in ${sum((job) => job.rounds)} round(s) and ${sum((job) => job.requests)} model request(s)`;
}

/** The check "Omega spend" of npm run verify: the numbers add up, and a job is marked stopped exactly when it is over the budget. */
export function checkSpend(night: string, nightDir: string): Check {
	const name = "Omega spend";
	try {
		const saved = readSpend(nightDir);
		const problems: string[] = [];
		for (const [id, job] of Object.entries(saved.jobs)) {
			if (job.totalTokens !== job.inputTokens + job.outputTokens) problems.push(`${id}: the total is not input plus output`);
			if (job.stopped !== (saved.limit > 0 && job.totalTokens > saved.limit)) problems.push(`${id}: ${job.totalTokens} tokens with a budget of ${saved.limit}, and stopped is ${job.stopped}`);
		}
		const stopped = Object.values(saved.jobs).filter((job) => job.stopped).length;
		const budget = saved.limit > 0 ? `a budget of ${saved.limit} tokens per job, ${stopped} job(s) stopped by it` : "no budget set";
		return { night, name, result: problems.length === 0 ? "PASS" : "FAIL", detail: [`${spendSummary(saved)}; ${budget}`, ...problems.slice(0, 5)].join("; ") };
	} catch (error) {
		return { night, name, result: "FAIL", detail: `the saved spend cannot be read: ${error instanceof Error ? error.message : String(error)}` };
	}
}
