/**
 * The outside actions of a night in Omega's side-effect ledger (src/effects.ts) and verify's check of it (src/verify-effects.ts).
 *   - an action is written once: the second claim of the same (job, stage) is refused, and effects.json lists the rows
 *   - once() runs an action a single time, also in a new process after a kill, and says so in the night log
 *   - without a usable ledger the action still runs
 *   - verify passes a ledger that fits the job cards and fails a merged job without its merge
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { EFFECTS_FILE, EFFECTS_LIST, claimEffect, effectsSummary, once, readEffects, recordEffect } = await import("../dist/effects.js");
const { checkEffects, effectProblems, mergedJobs } = await import("../dist/verify-effects.js");

function newNight(): { runs: string; night: string } {
	const runs = mkdtempSync(join(tmpdir(), "nighttrace-effects-"));
	const night = join(runs, "night9");
	mkdirSync(join(night, "jobs"), { recursive: true });
	return { runs, night };
}

// The child half of the kill test: claim a comment, then get killed before the process can end by itself.
if (process.env.EFFECTS_KILL_DIR) {
	await once(process.env.EFFECTS_KILL_DIR, "job-1", "comment:waits:abc1234", { pr: 7 }, async () => {
		writeFileSync(join(process.env.EFFECTS_KILL_DIR ?? "", "acted.txt"), "1");
		process.kill(process.pid, "SIGKILL");
	});
}

test("effects: an outside action is written once, and effects.json lists the rows", () => {
	const { runs, night } = newNight();
	try {
		assert.deepEqual(readEffects(night), []);
		assert.equal(claimEffect(night, "job-1", "pr-create", { pr: 7 }), true);
		assert.equal(claimEffect(night, "job-1", "pr-create", { pr: 8 }), false);
		assert.equal(claimEffect(night, "job-2", "pr-create", { pr: 9 }), true);
		recordEffect(night, "job-1", "merge", { pr: 7, commit: "abc1234" });
		recordEffect(night, "job-1", "merge", { pr: 7, commit: "abc1234" });

		const effects = readEffects(night);
		assert.deepEqual(effects.map((e: { job: string; stage: string }) => `${e.job} ${e.stage}`).sort((a: string, b: string) => a.localeCompare(b)), ["job-1 merge", "job-1 pr-create", "job-2 pr-create"]);
		assert.deepEqual(effects.find((e: { job: string; stage: string }) => e.job === "job-1" && e.stage === "pr-create").facts, { pr: 7 });
		assert.equal(effectsSummary(effects).split(", ").sort((a: string, b: string) => a.localeCompare(b)).join(", "), "1 merge, 2 pr-create");
		assert.equal(JSON.parse(readFileSync(join(night, EFFECTS_LIST), "utf8")).length, 3);
	} finally {
		rmSync(runs, { recursive: true, force: true });
	}
});

test("effects: once() runs an action a single time and says in the night log when it is not done again", async () => {
	const { runs, night } = newNight();
	process.env.NIGHTTRACE_RUNS_DIR = runs;
	try {
		let ran = 0;
		const act = async () => {
			ran += 1;
		};
		assert.equal(await once(night, "job-1", "comment:waits:abc1234", { pr: 7 }, act), true);
		assert.equal(await once(night, "job-1", "comment:waits:abc1234", { pr: 7 }, act), false);
		assert.equal(await once(night, "job-1", "comment:waits:def5678", { pr: 7 }, act), true);
		assert.equal(ran, 2);
		const log = readFileSync(join(runs, "night-shift.log"), "utf8");
		assert.equal(log.includes("NightTrace, job-1: comment:waits:abc1234 was done before a restart, not done again (Omega side-effect ledger)"), true);
	} finally {
		delete process.env.NIGHTTRACE_RUNS_DIR;
		rmSync(runs, { recursive: true, force: true });
	}
});

test("effects: a process killed in the middle of an action does not repeat it after the restart", async () => {
	const { runs, night } = newNight();
	process.env.NIGHTTRACE_RUNS_DIR = runs;
	try {
		const child = spawnSync(process.execPath, ["--test", "--test-force-exit", "test/effects.test.ts"], { env: { ...process.env, EFFECTS_KILL_DIR: night, NODE_TEST_CONTEXT: undefined }, encoding: "utf8" });
		assert.notEqual(child.status, 0);
		assert.equal(readFileSync(join(night, "acted.txt"), "utf8"), "1");

		let ranAgain = false;
		const done = await once(night, "job-1", "comment:waits:abc1234", { pr: 7 }, async () => {
			ranAgain = true;
		});
		assert.deepEqual([done, ranAgain], [false, false]);
		assert.deepEqual(readEffects(night).map((e: { stage: string }) => e.stage), ["comment:waits:abc1234"]);
	} finally {
		delete process.env.NIGHTTRACE_RUNS_DIR;
		rmSync(runs, { recursive: true, force: true });
	}
});

test("effects: without a usable ledger the action still runs", async () => {
	const { runs, night } = newNight();
	try {
		mkdirSync(join(night, EFFECTS_FILE));
		let ran = 0;
		assert.equal(await once(night, "job-1", "comment:gave-up", { pr: 7 }, async () => {
			ran += 1;
		}), true);
		assert.equal(ran, 1);
		assert.equal(checkEffects("night9", night).result, "FAIL");
	} finally {
		rmSync(runs, { recursive: true, force: true });
	}
});

test("verify: the effects check passes a ledger that fits the job cards and fails a merged job without its merge", () => {
	const { runs, night } = newNight();
	try {
		const card = (id: string, status: string) => writeFileSync(join(night, "jobs", `${id}.job.json`), JSON.stringify({ id, status }));
		card("job-1", "merged");
		card("job-2", "ready-for-review");
		writeFileSync(join(night, "jobs", "broken.job.json"), "not json");
		recordEffect(night, "job-1", "pr-create", { pr: 7 });
		recordEffect(night, "job-1", "merge", { pr: 7, commit: "abc1234" });
		recordEffect(night, "job-2", "pr-create", { pr: 8 });

		assert.deepEqual(mergedJobs(night), ["job-1"]);
		const good = checkEffects("night9", night);
		assert.equal(good.result, "PASS");
		assert.equal(good.detail.includes("3 outside action(s), each written once to Omega's side-effect ledger"), true);
		assert.equal(good.detail.includes("1 merged job(s), each with its merge in the ledger"), true);

		card("job-3", "merged");
		const bad = checkEffects("night9", night);
		assert.equal(bad.result, "FAIL");
		assert.equal(bad.detail.includes("job-3 is merged on its card, and the ledger has no merge for it"), true);

		const row = { job: "job-1", stage: "merge", at: "", facts: {} };
		assert.deepEqual(effectProblems([row, row, { ...row, job: "" }], []), ["job-1 merge is there twice", "a row without a job or a stage"]);
		assert.deepEqual(mergedJobs(join(runs, "no-night")), []);
	} finally {
		rmSync(runs, { recursive: true, force: true });
	}
});
