/**
 * npm run verify: the checks a judge can run with no keys.
 * The first tests read the nights published in runs/, so the README cannot drift away from the evidence.
 * The others build a small night in a temp folder and break it in one way at a time.
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	checkGate, checkLength, checkMerges, checkNoRepeats, checkPlug, findNights, formatChecks, lineTime, parseWatch, verifyAll, verifyNight,
} from "../dist/verify.js";

const RUNS = join(dirname(fileURLToPath(import.meta.url)), "..", "runs");

function resultOf(checks: { name: string; result: string }[], name: string): string {
	return checks.find((c) => c.name === name)?.result ?? "missing";
}

function withNight(cards: object[], run: (runsDir: string, nightDir: string) => void): void {
	const runsDir = mkdtempSync(join(tmpdir(), "nighttrace-verify-test-"));
	const nightDir = join(runsDir, "nightx");
	mkdirSync(join(nightDir, "jobs"), { recursive: true });
	cards.forEach((card, i) => writeFileSync(join(nightDir, "jobs", `job${i}.job.json`), JSON.stringify(card)));
	try {
		run(runsDir, nightDir);
	} finally {
		rmSync(runsDir, { recursive: true, force: true });
	}
}

const goodMerge = {
	id: "a", status: "merged", steps: ["branch", "fix", "test", "guard", "push", "gate"], prNumber: 1,
	commitHash: "a".repeat(40), guardDetails: "all checks passed", testResults: [{ passed: true }, { passed: true }, { passed: true }],
};

test("verify: night 3 as published passes every check, with both kills and a 7-hour stretch", async () => {
	const checks = await verifyNight(RUNS, "night3");
	// Night 3 is sealed: the ninth check reads every run file against its SHA-256 sum
	assert.equal(checks.length, 9);
	assert.equal(checks.find((c) => c.name === "Run files unchanged since the seal")?.detail, "133 file(s) match their SHA-256 sums in SHA256SUMS");
	assert.deepEqual(checks.filter((c) => c.result !== "PASS"), []);
	assert.match(checks.find((c) => c.name === "pull the plug")?.detail ?? "", /2 kill/);
	assert.match(checks.find((c) => c.name === "6 hours without a restart")?.detail ?? "", /longest stretch 7 h 03 min/);
	assert.match(checks.find((c) => c.name === "Omega journal")?.detail ?? "", /67 steps read back by Omega's store: 65 succeeded, 2 cut off by a kill/);
});

test("verify: every published night passes or is skipped, never fails", async () => {
	const checks = await verifyAll(RUNS, false);
	assert.ok(findNights(RUNS).includes("night2"));
	assert.deepEqual(checks.filter((c) => c.result === "FAIL"), []);
	assert.equal(resultOf(checks.filter((c) => c.night === "night2"), "pull the plug"), "PASS");
});

test("parseWatch reads the new and the old wording of the watch log", () => {
	const fresh = parseWatch([
		"2026-12-20T23:00:03+05:30 starting the night process (start 1)",
		"2026-12-20T23:38:23+05:30 the night process ended with code 137",
		"2026-12-20T23:38:53+05:30 starting the night process (start 2)",
		"2026-12-21T07:00:09+05:30 the night finished normally",
	].join(String.fromCharCode(10)));
	assert.equal(fresh.starts.length, 2);
	assert.equal(fresh.kills.length, 1);
	assert.equal(fresh.finished, true);
	const old = parseWatch("2026-12-20 11:33:29 IST starting night process (start 1)");
	assert.equal(old.starts[0], lineTime("2026-12-20T11:33:29+05:30 x"));
	assert.equal(old.finished, false);
});

test("pull the plug: a kill with no new start fails, a restart after 30 seconds passes, no kill is skipped", () => {
	const kill = Date.parse("2026-12-20T23:38:23+05:30");
	assert.equal(checkPlug("n", { starts: [kill - 1000], kills: [kill], finished: false }).result, "FAIL");
	assert.equal(checkPlug("n", { starts: [kill - 1000, kill + 30_000], kills: [kill], finished: true }).result, "PASS");
	assert.equal(checkPlug("n", { starts: [kill + 600_000], kills: [kill], finished: true }).result, "FAIL");
	assert.equal(checkPlug("n", { starts: [kill], kills: [], finished: true }).result, "SKIP");
	assert.equal(checkPlug("n", undefined).result, "SKIP");
});

test("6 hours without a restart: a restart in the middle of a 7-hour night fails, an untouched 7 hours pass", () => {
	withNight([], (_runsDir, nightDir) => {
		const start = Date.parse("2026-12-20T23:00:00+05:30");
		const hour = 3_600_000;
		const trace = [{ kind: "workflow.started", timestamp: new Date(start).toISOString() }, { kind: "workflow.checkpointed", timestamp: new Date(start + 7 * hour).toISOString() }];
		writeFileSync(join(nightDir, "trace.json"), JSON.stringify(trace));
		assert.equal(checkLength("n", nightDir, { starts: [start], kills: [], finished: true }).result, "PASS");
		assert.equal(checkLength("n", nightDir, { starts: [start, start + 3 * hour], kills: [], finished: true }).result, "FAIL");
		assert.equal(checkLength("n", nightDir, undefined).result, "SKIP");
	});
});

test("no repeated work: the same pull request number on two jobs fails, and so does a job that did a step twice", () => {
	withNight([goodMerge, { ...goodMerge, id: "b", prNumber: 2 }], (_runsDir, nightDir) => {
		assert.equal(checkNoRepeats("n", nightDir).result, "PASS");
	});
	withNight([goodMerge, { ...goodMerge, id: "b" }], (_runsDir, nightDir) => {
		assert.equal(checkNoRepeats("n", nightDir).result, "FAIL");
	});
	withNight([{ ...goodMerge, steps: ["branch", "fix", "branch"] }], (_runsDir, nightDir) => {
		const check = checkNoRepeats("n", nightDir);
		assert.equal(check.result, "FAIL");
		assert.match(check.detail, /repeated step: a/);
	});
});

test("merge evidence: a merged job needs 3 passing test runs, the guard, a commit and the gate step", () => {
	withNight([goodMerge], (_runsDir, nightDir) => {
		assert.equal(checkMerges("n", nightDir).result, "PASS");
	});
	// Night 7: a restart cut the fix step before it saved the commit; the Checker's evidence names it
	const evidence = { sha: "a".repeat(40), tests: { runs: 3, passed: 3 }, guard: "PASS", sonar: "PASS", checkedAt: "2026-12-22T19:57:56Z" };
	withNight([{ ...goodMerge, commitHash: undefined, evidence }], (_runsDir, nightDir) => {
		assert.equal(checkMerges("n", nightDir).result, "PASS");
	});
	const broken = [
		{ ...goodMerge, testResults: [{ passed: true }, { passed: true }] },
		{ ...goodMerge, testResults: [{ passed: true }, { passed: false }, { passed: true }] },
		{ ...goodMerge, steps: ["branch", "fix", "test", "guard", "push"] },
		{ ...goodMerge, guardDetails: "a test was weakened" },
		{ ...goodMerge, commitHash: "" },
		{ ...goodMerge, commitHash: undefined, evidence: { ...evidence, sonar: "FAIL" } },
	];
	for (const card of broken) {
		withNight([card], (_runsDir, nightDir) => {
			assert.equal(checkMerges("n", nightDir).result, "FAIL");
		});
	}
	withNight([{ ...goodMerge, status: "ready-for-review" }], (_runsDir, nightDir) => {
		assert.equal(checkMerges("n", nightDir).result, "SKIP");
	});
});

test("SonarQube gate: OK passes; ERROR, a missing status, an HTTP error and no network fail", async () => {
	const answer = (status: number, body: object): typeof fetch => (async () => new Response(JSON.stringify(body), { status })) as typeof fetch;
	assert.equal((await checkGate("k", answer(200, { projectStatus: { status: "OK" } }))).result, "PASS");
	assert.equal((await checkGate("k", answer(200, { projectStatus: { status: "ERROR" } }))).result, "FAIL");
	assert.equal((await checkGate("k", answer(200, {}))).result, "FAIL");
	assert.equal((await checkGate("k", answer(404, {}))).result, "FAIL");
	const offline = (async () => { throw new Error("no network"); }) as typeof fetch;
	assert.equal((await checkGate("k", offline)).result, "FAIL");
});

test("formatChecks ends with the counts, and a folder with no nights gives no checks", async () => {
	const lines = formatChecks([
		{ night: "n", name: "a", result: "PASS", detail: "x" },
		{ night: "n", name: "b", result: "FAIL", detail: "y" },
		{ night: "n", name: "c", result: "SKIP", detail: "z" },
	]);
	assert.match(lines[0], /^PASS {2}n/);
	assert.match(lines[lines.length - 1], /^1 passed, 1 failed, 1 skipped/);
	withNight([], (runsDir) => {
		assert.deepEqual(findNights(runsDir), []);
	});
	assert.deepEqual(findNights(join(RUNS, "no-such-folder")), []);
});
