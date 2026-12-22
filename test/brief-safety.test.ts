/**
 * The night's safety records in the Morning Brief (src/brief-safety.ts).
 *   - a night that kept all five records gets five lines, with the numbers of those records
 *   - what went wrong is said: a refused action, a job stopped at its budget, a failed case, a broken audit chain
 *   - a night without the records gets no line, and a record that cannot be read gives no line and no error
 *   - the lines are part of the Brief that is sent
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "nighttrace-brief-safety-"));
process.env.NIGHTTRACE_RUNS_DIR = join(root, "log");
const { safetyFacts, safetyLines } = await import("../dist/brief-safety.js");
const { allowed, AUDIT_FILE } = await import("../dist/access.js");
const { recordEffect } = await import("../dist/effects.js");
const { KILLED_TEXT, SESSIONS_FILE } = await import("../dist/fix-sessions.js");
const { SPEND_FILE } = await import("../dist/spend.js");
const { DRILL_EVAL_FILE } = await import("../dist/drill-eval.js");
const { buildBrief } = await import("../dist/brief.js");
const { briefLines, briefText } = await import("../dist/brief-lines.js");

type Line = { parts: { text: string; bold?: boolean }[]; note?: string; tone: string };
const text = (line: Line) => line.parts.map((part) => part.text).join("") + (line.note ? ` ${line.note}` : "");
const job = (totalTokens: number, requests: number, stopped: boolean) => ({ inputTokens: totalTokens - 10, outputTokens: 10, totalTokens, rounds: 1, requests, stopped });
const evaluation = (passedCases: number, cases: number) => ({ suite: "nighttrace-guard-drill", workflow: "nighttrace-guards", passed: passedCases === cases, score: 1, cases, passedCases, failedCases: cases - passedCases, wrong: [] });
const round = (name: string, message: string) => ({ job: name, round: 1, status: message ? "failed" : "succeeded", startedAt: "", endedAt: "", exitCode: 0, message });

/** A night folder. */
function night(name: string): string {
	const dir = join(root, name);
	mkdirSync(dir, { recursive: true });
	return dir;
}

/** A night that kept all five records and where nothing went wrong. */
async function goodNight(name: string): Promise<string> {
	const dir = night(name);
	writeFileSync(join(dir, DRILL_EVAL_FILE), JSON.stringify(evaluation(22, 22)));
	assert.equal(await allowed(dir, "Fixer", "change", "branch", "nighttrace/job-1", "job-1"), true);
	assert.equal(await allowed(dir, "Checker", "push", "branch", "nighttrace/job-1", "job-1"), true);
	assert.equal(await allowed(dir, "Checker", "open", "pull-request", "job-1", "job-1"), true);
	recordEffect(dir, "job-1", "pr-create", { pr: 7 });
	recordEffect(dir, "job-1", "merge", { pr: 7 });
	writeFileSync(join(dir, SPEND_FILE), JSON.stringify({ limit: 1000000, jobs: { "job-1": job(635192, 31, false), "job-2": job(1204, 1, false) } }));
	writeFileSync(join(dir, SESSIONS_FILE), JSON.stringify([round("job-1", "")]));
	return dir;
}

test("brief safety: a night that kept all five records gets a line for each, with its numbers", async () => {
	const dir = await goodNight("night-good");
	const facts = safetyFacts(dir);
	assert.deepEqual(facts, {
		evaluation: { passed: 22, cases: 22 },
		access: { asked: 3, refused: 0, chainWhole: true },
		effects: "1 merge, 1 pr-create",
		spend: { jobs: 2, tokens: 636396, requests: 32, stopped: 0, limit: 1000000 },
		cutOff: 0,
	});
	const lines = safetyLines(facts);
	assert.deepEqual(lines.map(text), [
		"Guards checked before the night: 22 of 22 cases passed in Omega's evaluation",
		"Access policy: 3 outside actions asked, 0 refused (Omega's audit chain is whole)",
		"Done outside, each written once to Omega's ledger: 1 merge, 1 pr-create",
		"Local model: 636,396 tokens in 32 requests, $0 (no job went over its budget of 1,000,000 tokens)",
	]);
	assert.deepEqual(lines.map((line: Line) => line.tone), ["good", "plain", "plain", "plain"]);
});

test("brief safety: what went wrong is said: a refused action, a stopped job, a failed case and a cut-off run", async () => {
	const dir = await goodNight("night-wrong");
	assert.equal(await allowed(dir, "Fixer", "merge", "pull-request", "job-1", "job-1"), false);
	writeFileSync(join(dir, DRILL_EVAL_FILE), JSON.stringify(evaluation(21, 22)));
	writeFileSync(join(dir, SPEND_FILE), JSON.stringify({ limit: 1000000, jobs: { "job-1": job(1432118, 1, true) } }));
	writeFileSync(join(dir, SESSIONS_FILE), JSON.stringify([round("job-1", KILLED_TEXT), round("job-1", "")]));
	const lines = safetyLines(safetyFacts(dir));
	assert.deepEqual(lines.map(text), [
		"Guards checked before the night: 21 of 22 cases passed in Omega's evaluation",
		"Access policy: 4 outside actions asked, 1 refused (Omega's audit chain is whole)",
		"Done outside, each written once to Omega's ledger: 1 merge, 1 pr-create",
		"Local model: 1,432,118 tokens in 1 request, $0 (1 job was stopped at the budget of 1,000,000 tokens)",
		"1 Tirion run was cut off by a stop: the job carried on in the same Tirion session",
	]);
	assert.deepEqual(lines.map((line: Line) => line.tone), ["warn", "plain", "plain", "warn", "plain"]);

	writeFileSync(join(dir, SPEND_FILE), JSON.stringify({ limit: 0, jobs: { a: job(50, 2, false), b: job(60, 2, true), c: job(70, 2, true) } }));
	writeFileSync(join(dir, SESSIONS_FILE), JSON.stringify([round("a", KILLED_TEXT), round("b", KILLED_TEXT)]));
	const more = safetyLines(safetyFacts(dir)).map(text);
	assert.equal(more[3], "Local model: 180 tokens in 6 requests, $0 (no token budget was set)");
	assert.equal(more[4], "2 Tirion runs were cut off by a stop: each job carried on in its own Tirion session");
	writeFileSync(join(dir, SPEND_FILE), JSON.stringify({ limit: 100, jobs: { b: job(160, 2, true), c: job(170, 2, true) } }));
	assert.ok(safetyLines(safetyFacts(dir)).map(text)[3].endsWith("(2 jobs were stopped at the budget of 100 tokens)"));
});

test("brief safety: a changed audit log is named as a broken chain", async () => {
	const dir = await goodNight("night-changed");
	const file = join(dir, AUDIT_FILE);
	const log = JSON.parse(readFileSync(file, "utf8"));
	log.entries[1].authorization.principalId = "Reviewer";
	writeFileSync(file, JSON.stringify(log));
	const line = safetyLines(safetyFacts(dir))[1];
	assert.equal(text(line), "Access policy: 3 outside actions asked, 0 refused (Omega's audit chain is broken: look at audit.json)");
	assert.equal(line.tone, "warn");
});

test("brief safety: no record, no line; a record that cannot be read gives no line and no error", () => {
	const empty = night("night-empty");
	assert.deepEqual(safetyFacts(empty), { evaluation: undefined, access: undefined, effects: undefined, spend: undefined, cutOff: undefined });
	assert.deepEqual(safetyLines(safetyFacts(empty)), []);
	assert.deepEqual(safetyLines(undefined), []);

	const bad = night("night-bad");
	for (const file of [DRILL_EVAL_FILE, AUDIT_FILE, SPEND_FILE, SESSIONS_FILE]) writeFileSync(join(bad, file), "this is not JSON");
	assert.deepEqual(safetyLines(safetyFacts(bad)), []);
	writeFileSync(join(bad, DRILL_EVAL_FILE), JSON.stringify({ suite: "x" }));
	writeFileSync(join(bad, SPEND_FILE), JSON.stringify({ limit: 5, jobs: {} }));
	assert.deepEqual(safetyLines(safetyFacts(bad)), []);
});

test("brief safety: the lines are part of the Brief that is sent", async () => {
	const dir = await goodNight("night-sent");
	const brief = buildBrief(dir, [], []);
	assert.deepEqual(brief.safety.access, { asked: 3, refused: 0, chainWhole: true });
	const all = briefLines(brief).map(text);
	assert.ok(all.includes("Access policy: 3 outside actions asked, 0 refused (Omega's audit chain is whole)"));
	assert.ok(all.includes("Local model: 636,396 tokens in 32 requests, $0 (no job went over its budget of 1,000,000 tokens)"));
	assert.ok(briefText(brief).includes("Guards checked before the night: 22 of 22 cases passed in Omega's evaluation"));
	assert.equal(briefLines(buildBrief(night("night-plain"), [], [])).some((line: Line) => text(line).includes("Access policy")), false);
	rmSync(root, { recursive: true, force: true });
});
