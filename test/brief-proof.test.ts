/**
 * The Morning Brief leads with what matters (src/brief-lines.ts, src/brief-proof.ts).
 *   - the order: merged work, what waits for a person, what was refused, receipts, recovery, the gate, the run time
 *   - receipts and approvals are counted from what the night saved; a night without them has no such line
 *   - the longest stretch without a stop is measured from the starts and stops of the night process
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { buildBrief } = await import("../dist/brief.js");
const { briefLines, briefText } = await import("../dist/brief-lines.js");
const { approvalFacts, longestStretchMs, receiptFacts } = await import("../dist/brief-proof.js");
const { saveReceipts } = await import("../dist/receipts.js");
const { PAUSES_FILE } = await import("../dist/pauses.js");

const SHA = "3ecd456a15be75cd8f52587f263b0939aac7ca50";
const evidence = { sha: SHA, tests: { runs: 3, passed: 3 }, guard: "PASS", sonar: "PASS", checkedAt: "2026-12-22T01:00:00.000Z" };
const at = (t: string) => ({ at: t, ms: Date.parse(t), pid: 1 });
const MORNING = Date.parse("2026-12-23T05:00:00+05:30");

/** A night with one merged job, one that waits for a person and one that gave up. */
function night() {
	const runs = mkdtempSync(join(tmpdir(), "nighttrace-brief-proof-"));
	const dir = join(runs, "night9");
	mkdirSync(join(dir, "jobs"), { recursive: true });
	const jobs = [
		{ id: "sonar-1", kind: "issue-fix", title: "Fix one", status: "merged", prNumber: 1, commitHash: SHA, evidence },
		{ id: "pkg-a", kind: "package-update", title: "Update a", status: "ready-for-review", prNumber: 2, commitHash: SHA, evidence },
		{ id: "pkg-b", kind: "package-update", title: "Update b", status: "gave-up", gaveUpReason: "gave-up: npm install failed" },
	];
	for (const job of jobs) writeFileSync(join(dir, "jobs", `${job.id}.job.json`), JSON.stringify(job));
	writeFileSync(join(dir, "starts.json"), JSON.stringify([at("2026-12-22T23:00:00+05:30"), at("2026-12-23T01:01:00+05:30")]));
	writeFileSync(`${dir}-watch.log`, "2026-12-23T01:00:00+05:30 the night process ended with code 137");
	return { runs, dir };
}

test("brief: merged work first, then what waits for a person and what was refused, receipts, recovery, the gate, the run time", async () => {
	const { runs, dir } = night();
	process.env.TARGET_REPO = "owner/repo";
	try {
		await saveReceipts(dir);
		const approval = { kind: "approval", reason: "a major version jump", omega: ["waiting"], at: "2026-12-23T00:00:00.000Z" };
		writeFileSync(join(dir, PAUSES_FILE), JSON.stringify([
			{ ...approval, id: "pkg-a", status: "waiting" },
			{ ...approval, id: "pkg-x", status: "approved", omega: ["waiting", "succeeded"], resumed: true },
			{ ...approval, id: "pkg-y", status: "declined", omega: ["waiting", "refused"], resumed: false },
			{ kind: "wait", id: "round-1", reason: "no job", status: "resumed", omega: ["waiting", "succeeded"], at: "2026-12-23T00:10:00.000Z" },
		]));
		assert.deepEqual(receiptFacts(dir), { total: 3, passed: 1, warning: 1, failed: 1 });
		assert.deepEqual(approvalFacts(dir), { waiting: 1, approved: 1, declined: 1, resumed: 1 });
		const b = buildBrief(dir, [], [], undefined, MORNING);
		assert.deepEqual([b.receipts, b.approvals, b.longest], [receiptFacts(dir), approvalFacts(dir), "3h 59m"]);
		const text = briefLines(b).map((l: { parts: { text: string }[]; note?: string }) => l.parts.map((p) => p.text).join("") + (l.note ? ` ${l.note}` : ""));
		assert.deepEqual(text, [
			"1 pull request merged (1 SonarQube fix)",
			"Needs you: 1 pull request to approve",
			"1 job skipped safely (1 failed to install)",
			"Proof receipts: 3 receipts saved by Omega (1 passed, 1 warning, 1 failed)",
			"1:00 AM: the process stopped. Picked up again 60 seconds later, with finished jobs skipped",
			"Approvals held by Omega: 1 waiting, 1 approved, 1 declined (1 answer resumed the waiting run from its checkpoint)",
			"SonarQube quality gate: Passed on all 2 PRs",
			"Ran 6h 00m in total (1 stop; longest stretch without a stop: 3h 59m)",
		]);
		assert.ok(briefText(b).includes("- Proof receipts: 3 receipts saved by Omega (1 passed, 1 warning, 1 failed)"));
	} finally {
		delete process.env.TARGET_REPO;
		rmSync(runs, { recursive: true, force: true });
	}
});

test("brief: a night without receipts, approvals or a stop has no such line and says it ran without a stop", () => {
	const { runs, dir } = night();
	try {
		writeFileSync(join(dir, "starts.json"), JSON.stringify([at("2026-12-22T23:00:00+05:30")]));
		assert.equal(receiptFacts(dir), undefined);
		assert.equal(approvalFacts(dir), undefined);
		writeFileSync(join(dir, "receipts.json"), JSON.stringify({ version: 1, records: [] }));
		assert.equal(receiptFacts(dir), undefined, "an empty store gives no line");
		const lines = briefLines(buildBrief(dir, [], [], undefined, MORNING)).map((l: { parts: { text: string }[]; note?: string }) => l.parts.map((p) => p.text).join("") + (l.note ? ` ${l.note}` : ""));
		assert.equal(lines.some((l: string) => l.startsWith("Proof receipts") || l.startsWith("Approvals")), false);
		assert.equal(lines.at(-1), "Ran 6h 00m in total (without a stop)");
		const starts = [at("2026-12-22T23:00:00+05:30"), at("2026-12-23T02:00:00+05:30")];
		assert.equal(longestStretchMs(starts, [{ stoppedAt: "2026-12-23T01:00:00+05:30", seconds: 3600 }], MORNING), 3 * 3600000);
		assert.equal(longestStretchMs(starts, [{ stoppedAt: "not a time", seconds: 0 }], MORNING), 6 * 3600000);
		assert.equal(longestStretchMs([], [], MORNING), 0);
	} finally {
		rmSync(runs, { recursive: true, force: true });
	}
});
