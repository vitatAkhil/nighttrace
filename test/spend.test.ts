/**
 * The token budget of a job (src/spend.ts), counted and judged with Omega's spend budget.
 *   - the budget: 1,000,000 tokens unless NIGHT_JOB_TOKENS says otherwise, and off or 0 only counts
 *   - a round is read from Tirion's result file and added to the job; over the budget the job gets no further round
 *   - the spend survives a restart, because it is kept in the night's folder
 *   - verify adds the numbers up and names a job that is over the budget and not marked stopped
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "nighttrace-spend-"));
process.env.NIGHTTRACE_RUNS_DIR = join(root, "log");
delete process.env.NIGHT_JOB_TOKENS;
const { JOB_TOKEN_BUDGET, SPEND_FILE, addRound, chargeRound, checkSpend, readSpend, roundUsage, spendSummary, tokenBudget } = await import("../dist/spend.js");

/** A Tirion result file with this usage. */
function result(name: string, input: number, output: number, requests: number): string {
	const file = join(root, name);
	writeFileSync(file, JSON.stringify({ session_id: "sess_1", usage: { turn: { input_tokens: input, output_tokens: output, provider_request_attempts: requests } } }));
	return file;
}

test("spend: the budget is 1,000,000 tokens unless the setting says otherwise", () => {
	assert.equal(JOB_TOKEN_BUDGET, 1000000);
	assert.equal(tokenBudget(undefined), 1000000);
	assert.equal(tokenBudget(""), 1000000);
	assert.equal(tokenBudget(" 250000.9 "), 250000);
	assert.equal(tokenBudget("off"), 0);
	assert.equal(tokenBudget("0"), 0);
	assert.equal(tokenBudget("-5"), 0);
});

test("spend: a round is read from Tirion's result file, and a missing or broken file counts as nothing", () => {
	assert.deepEqual(roundUsage(result("r1.json", 493973, 2049, 25)), { inputTokens: 493973, outputTokens: 2049, requests: 25 });
	assert.deepEqual(roundUsage(join(root, "no-such-file.json")), { inputTokens: 0, outputTokens: 0, requests: 0 });
	writeFileSync(join(root, "broken.json"), "this is not JSON");
	assert.deepEqual(roundUsage(join(root, "broken.json")), { inputTokens: 0, outputTokens: 0, requests: 0 });
	writeFileSync(join(root, "bare.json"), JSON.stringify({ session_id: "sess_2" }));
	assert.deepEqual(roundUsage(join(root, "bare.json")), { inputTokens: 0, outputTokens: 0, requests: 0 });
});

test("spend: Omega adds the rounds up, and over the budget the job gets no further round", () => {
	const one = addRound(undefined, { inputTokens: 493973, outputTokens: 2049, requests: 25 }, "qwen3-coder:latest", 1000000);
	assert.deepEqual(one, { spend: { inputTokens: 493973, outputTokens: 2049, totalTokens: 496022, rounds: 1, requests: 25, stopped: false }, over: undefined });
	const two = addRound(one.spend, { inputTokens: 600000, outputTokens: 1000, requests: 30 }, "qwen3-coder:latest", 1000000);
	assert.deepEqual(two.spend, { inputTokens: 1093973, outputTokens: 3049, totalTokens: 1097022, rounds: 2, requests: 55, stopped: true });
	assert.equal(two.over, "over the job's token budget: 1097022 of 1000000 tokens (Omega spend budget)");
	assert.equal(addRound(one.spend, { inputTokens: 600000, outputTokens: 1000, requests: 30 }, "qwen3-coder:latest", 0).over, undefined);
	assert.equal(addRound(one.spend, { inputTokens: 503978, outputTokens: 0, requests: 1 }, "qwen3-coder:latest", 1000000).over, undefined);
});

test("spend: the night keeps the spend of every job, also over a restart, and logs a stopped job", async () => {
	const dir = join(root, "night-a");
	mkdirSync(dir);
	assert.deepEqual(readSpend(dir), { limit: 1000000, jobs: {} });
	assert.equal(await chargeRound(dir, "job-1", result("a1.json", 400000, 1000, 20), "qwen3-coder:latest"), undefined);
	assert.equal(await chargeRound(dir, "job-2", result("b1.json", 100000, 500, 9), "qwen3-coder:latest"), undefined);
	// What a second process finds after a restart is what the first one saved
	assert.equal(readSpend(dir).jobs["job-1"].totalTokens, 401000);
	assert.equal(await chargeRound(dir, "job-1", result("a2.json", 700000, 2000, 31), "qwen3-coder:latest"), "over the job's token budget: 1103000 of 1000000 tokens (Omega spend budget)");

	const saved = readSpend(dir);
	assert.deepEqual(saved.jobs["job-1"], { inputTokens: 1100000, outputTokens: 3000, totalTokens: 1103000, rounds: 2, requests: 51, stopped: true });
	assert.equal(saved.jobs["job-2"].stopped, false);
	assert.equal(spendSummary(saved), "2 job(s) used 1203500 tokens of the local model in 3 round(s) and 60 model request(s)");
	assert.ok(readFileSync(join(root, "log", "night-shift.log"), "utf8").includes("Fixer, job-1: over the job's token budget: 1103000 of 1000000 tokens (Omega spend budget), so no further round"));

	const check = checkSpend("night-a", dir);
	assert.equal(check.result, "PASS");
	assert.ok(check.detail.includes("a budget of 1000000 tokens per job, 1 job(s) stopped by it"));
});

test("spend: with the budget off the night only counts, and a spend that cannot be saved stops no job", async () => {
	const dir = join(root, "night-off");
	mkdirSync(dir);
	process.env.NIGHT_JOB_TOKENS = "off";
	try {
		assert.equal(await chargeRound(dir, "job-1", result("c1.json", 3000000, 1000, 80), "qwen3-coder:latest"), undefined);
	} finally {
		delete process.env.NIGHT_JOB_TOKENS;
	}
	assert.equal(readSpend(dir).limit, 0);
	assert.ok(checkSpend("night-off", dir).detail.includes("no budget set"));
	assert.equal(await chargeRound(join(root, "no-such-night"), "job-1", result("d1.json", 5000000, 1, 1), "qwen3-coder:latest"), undefined);
	assert.ok(readFileSync(join(root, "log", "night-shift.log"), "utf8").includes("the spend of job-1 could not be saved"));
});

test("spend: verify names numbers that do not add up, a job over the budget that is not stopped, and a file it cannot read", () => {
	const dir = join(root, "night-b");
	mkdirSync(dir);
	const job = (total: number, stopped: boolean, input = total) => ({ inputTokens: input, outputTokens: 0, totalTokens: total, rounds: 1, requests: 1, stopped });
	writeFileSync(join(dir, SPEND_FILE), JSON.stringify({ limit: 1000, jobs: { fine: job(900, false), over: job(1500, false), odd: job(500, false, 400) } }));
	const check = checkSpend("night-b", dir);
	assert.equal(check.result, "FAIL");
	assert.ok(check.detail.includes("over: 1500 tokens with a budget of 1000, and stopped is false"));
	assert.ok(check.detail.includes("odd: the total is not input plus output"));
	writeFileSync(join(dir, SPEND_FILE), "this is not JSON");
	assert.ok(checkSpend("night-b", dir).detail.includes("the saved spend cannot be read"));
	rmSync(root, { recursive: true, force: true });
});
