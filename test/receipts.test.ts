/**
 * Proof receipts (src/receipts.ts): every ended job gets one Omega evidence receipt in Omega's own store.
 *   - a merged job with complete evidence gets a passed receipt; without it, a warning
 *   - a given-up job gets a failed receipt with its reason; a job that waits for a person gets a warning
 *   - a job that has not ended gets none, and a second run adds nothing
 *   - npm run verify reads them back through Omega's store, which refuses a receipt that was changed
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileOmegaProofReceiptStore, isOmegaProofReceiptRecord, validateOmegaProofReceipt } from "@future-agi/omega-core";

const { ENDED, RECEIPTS_FILE, createReceiptsTool, receiptId, receiptInput, saveReceipts } = await import("../dist/receipts.js");

const SHA = "3ecd456a15be75cd8f52587f263b0939aac7ca50";
const evidence = { sha: SHA, tests: { runs: 3, passed: 3 }, guard: "PASS", sonar: "PASS", checkedAt: "2026-12-22T01:00:00.000Z" };
const merged = { id: "sonar-1", kind: "issue-fix", title: "Prefer Number.NaN over NaN", status: "merged", prNumber: 26, commitHash: SHA, guardDetails: "all checks passed", evidence };
const gaveUp = { id: "pkg-c8", kind: "package-update", status: "gave-up", gaveUpReason: "gave-up: c8@12.0.0 needs Node 20+, but the project supports Node 18" };
const waiting = { id: "sonar-2", kind: "issue-fix", status: "ready-for-review", prNumber: 27, commitHash: SHA, evidence: { ...evidence, sonar: "NOT_RUN" } };
const status = (input: { checks: { id: string; status: string }[] }, id: string) => input.checks.find((c) => c.id === id)?.status;

/** A night folder with these job records. */
function nightWith(jobs: { id: string }[]): string {
	const dir = join(mkdtempSync(join(tmpdir(), "nighttrace-receipts-")), "night9");
	mkdirSync(join(dir, "jobs"), { recursive: true });
	for (const job of jobs) writeFileSync(join(dir, "jobs", `${job.id}.job.json`), JSON.stringify(job));
	return dir;
}

test("receipts: a merged job with complete evidence gets a passed receipt that names its commit and its checks", () => {
	const input = receiptInput("night9", merged);
	assert.equal(input.status, "passed");
	assert.equal(input.surface, "nighttrace/night9");
	assert.deepEqual(input.subject, { kind: "issue-fix", id: "sonar-1", ref: SHA });
	assert.deepEqual(input.checks.map((c: { id: string }) => c.id), ["tests", "guard", "sonarqube-gate", "outcome"]);
	for (const id of ["tests", "guard", "sonarqube-gate", "outcome"]) assert.equal(status(input, id), "passed", id);
	assert.deepEqual(input.metadata, { night: "night9", jobStatus: "merged", title: "Prefer Number.NaN over NaN", pullRequest: 26 });
	assert.equal(receiptId("night9", merged), "night9:sonar-1:merged");
});

test("receipts: a merged job without complete evidence is a warning, never a pass", () => {
	assert.equal(receiptInput("night9", { ...merged, evidence: undefined }).status, "warning");
	const twoRuns = receiptInput("night9", { ...merged, evidence: { ...evidence, tests: { runs: 2, passed: 2 } } });
	assert.equal(twoRuns.status, "warning");
	assert.equal(status(twoRuns, "tests"), "failed");
	const redGate = receiptInput("night9", { ...merged, evidence: { ...evidence, sonar: "FAIL" } });
	assert.equal(redGate.status, "warning");
	assert.equal(status(redGate, "sonarqube-gate"), "failed");
});

test("receipts: a given-up job fails with its reason, and a check that did not run is skipped", () => {
	const input = receiptInput("night9", gaveUp);
	assert.equal(input.status, "failed");
	assert.deepEqual(input.subject, { kind: "package-update", id: "pkg-c8", ref: "no commit" });
	for (const id of ["tests", "guard", "sonarqube-gate"]) assert.equal(status(input, id), "skipped", id);
	assert.equal(status(input, "outcome"), "failed");
	assert.match(input.checks[3].assertions[0], /needs Node 20/);
	assert.equal(receiptInput("night9", { id: "x", status: "gave-up" }).checks[3].assertions[0], "given up, no reason kept");
	assert.equal(receiptInput("night9", { id: "x", status: "gave-up" }).subject.kind, "job");
});

test("receipts: a pull request that waits for a person is a warning", () => {
	const input = receiptInput("night9", waiting);
	assert.equal(input.status, "warning");
	assert.equal(status(input, "outcome"), "warning");
	assert.equal(status(input, "sonarqube-gate"), "skipped");
});

test("receipts: every ended job gets one receipt in Omega's store, a second run adds none, a later end adds one", async () => {
	const dir = nightWith([merged, gaveUp, waiting, { id: "sonar-3", status: "waits-for-gate" }]);
	try {
		writeFileSync(join(dir, "jobs", "broken.job.json"), "{ not json");
		writeFileSync(join(dir, "jobs", "nameless.job.json"), JSON.stringify({ status: "merged" }));
		writeFileSync(join(dir, "jobs", "sonar-1.json"), JSON.stringify({ id: "card", status: "merged" }));
		assert.deepEqual(await saveReceipts(dir), { saved: 3, total: 3 });
		assert.deepEqual(await saveReceipts(dir), { saved: 0, total: 3 });
		const store = new FileOmegaProofReceiptStore(join(dir, RECEIPTS_FILE));
		const records = await store.list();
		assert.deepEqual(records.map((r) => r.id).sort((a, b) => a.localeCompare(b)), ["night9:pkg-c8:gave-up", "night9:sonar-1:merged", "night9:sonar-2:ready-for-review"]);
		for (const record of records) {
			assert.ok(isOmegaProofReceiptRecord(record), record.id);
			assert.equal(validateOmegaProofReceipt(record.receipt).ok, true, record.id);
			assert.equal(record.source, "nighttrace");
			assert.ok(record.tags.includes("night9"));
		}
		assert.equal((await store.list({ status: "passed" })).length, 1);
		assert.equal((await store.get("night9:sonar-1:merged"))?.status, "passed");
		assert.equal((await store.get("night9:pkg-c8:gave-up"))?.status, "failed");

		writeFileSync(join(dir, "jobs", "sonar-2.job.json"), JSON.stringify({ ...waiting, status: "merged", evidence }));
		assert.deepEqual(await saveReceipts(dir), { saved: 1, total: 4 });
		assert.deepEqual(ENDED, ["merged", "ready-for-review", "gave-up"]);
	} finally {
		rmSync(join(dir, ".."), { recursive: true, force: true });
	}
});

test("receipts: the Omega tool saves the receipts and writes one line to the night log; a night with no jobs saves nothing", async () => {
	const dir = nightWith([merged]);
	const runs = join(dir, "..");
	process.env.NIGHTTRACE_RUNS_DIR = runs;
	try {
		const tool = createReceiptsTool(dir);
		assert.equal(tool.name, "receipts");
		assert.deepEqual(await tool.execute({}, {}), { status: "ok", saved: 1, total: 1 });
		assert.deepEqual(await tool.execute({}, {}), { status: "ok", saved: 0, total: 1 });
		const log = readFileSync(join(runs, "night-shift.log"), "utf8");
		assert.equal(log.split("Omega proof receipt").length, 2);
		assert.match(log, /Reporter, 1 new Omega proof receipt[(]s[)], 1 in receipts.json/);
		assert.deepEqual(await saveReceipts(join(runs, "night10")), { saved: 0, total: 0 });
	} finally {
		delete process.env.NIGHTTRACE_RUNS_DIR;
		rmSync(runs, { recursive: true, force: true });
	}
});

test("verify: the receipts check passes for untouched receipts, and fails for a changed one and for a merged job without one", async () => {
	const { checkReceipts, verifyNight } = await import("../dist/verify.js");
	const dir = nightWith([merged, gaveUp]);
	try {
		assert.equal((await verifyNight(join(dir, ".."), "night9")).some((c: { name: string }) => c.name === "Omega proof receipts"), false);
		await saveReceipts(dir);
		const good = await checkReceipts("night9", dir);
		assert.equal(good.result, "PASS");
		assert.equal(good.detail, "2 receipt(s) read back by Omega's store, none changed since it was made: 1 passed, 0 warning, 1 failed; every merged job has one");
		assert.equal((await verifyNight(join(dir, ".."), "night9")).at(-1)?.name, "Omega proof receipts");

		writeFileSync(join(dir, "jobs", "sonar-9.job.json"), JSON.stringify({ ...merged, id: "sonar-9" }));
		const missing = await checkReceipts("night9", dir);
		assert.equal(missing.result, "FAIL");
		assert.equal(missing.detail, "merged without a receipt: sonar-9");

		const file = join(dir, RECEIPTS_FILE);
		writeFileSync(file, readFileSync(file, "utf8").split("3 of 3 test runs").join("9 of 9 test runs"));
		const changed = await checkReceipts("night9", dir);
		assert.equal(changed.result, "FAIL");
		assert.match(changed.detail, /^Omega's store refuses the file: /);
	} finally {
		rmSync(join(dir, ".."), { recursive: true, force: true });
	}
});
