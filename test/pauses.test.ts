/**
 * Omega's wait and approval steps (src/pauses.ts).
 *   - the pause between rounds: waiting, the night's sleep, then resumed
 *   - a pull request that waits for a person: asked once, approved when merged, declined when closed, else still waiting
 *   - Omega keeps when an approval expires, and one that waits longer is named once as overdue
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { PAUSES_FILE, approvalMs, askPerson, createApprovalsTool, idlePause, markOverdue, omegaPause, prStatesFromGitHub, readPauses, settleApprovals } = await import("../dist/pauses.js");

const AT = () => new Date("2026-12-22T01:00:00.000Z");

/** A night folder with job cards. */
function nightWith(cards: object[], night = "night9", runs = mkdtempSync(join(tmpdir(), "nighttrace-pauses-"))) {
	const dir = join(runs, night);
	mkdirSync(join(dir, "jobs"), { recursive: true });
	cards.forEach((card, i) => writeFileSync(join(dir, "jobs", `job-${i}.job.json`), JSON.stringify(card)));
	return { runs, dir };
}

const held = { id: "pkg-a", status: "ready-for-review", prNumber: 7, holdReason: "a major version jump" };
const open = { id: "sonar-b", status: "ready-for-review", prNumber: 8 };
const merged = { id: "sonar-c", status: "merged", prNumber: 9 };

test("pauses: Omega's own answers: a wait waits and is resumed, an approval waits, is approved or is refused", async () => {
	assert.equal(await omegaPause("wait", "r"), "waiting");
	assert.equal(await omegaPause("wait", "r", { waitedMs: 5 }), "succeeded");
	assert.equal(await omegaPause("approval", "r"), "waiting");
	assert.equal(await omegaPause("approval", "r", { approved: true }), "succeeded");
	assert.equal(await omegaPause("approval", "r", { approved: false }), "refused");
});

test("pauses: the pause between rounds is waiting during the night's sleep and resumed after it", async () => {
	const { runs, dir } = nightWith([]);
	try {
		const slept: number[] = [];
		let during = "";
		const pause = await idlePause(dir, 3, 1800000, async (ms: number) => { slept.push(ms); during = readFileSync(join(dir, PAUSES_FILE), "utf8"); }, AT);
		assert.deepEqual(slept, [1800000]);
		assert.equal(JSON.parse(during)[0].status, "waiting");
		assert.deepEqual(pause, { kind: "wait", id: "round-3", reason: "round 3 is done; the next look at the repository is in 30 minute(s)", status: "resumed", omega: ["waiting", "succeeded"], at: "2026-12-22T01:00:00.000Z" });
		assert.deepEqual(readPauses(dir), [pause]);
		await idlePause(dir, 4, 60000, async () => undefined, AT);
		assert.deepEqual(readPauses(dir).map((p: { id: string }) => p.id), ["round-3", "round-4"]);
	} finally {
		rmSync(runs, { recursive: true, force: true });
	}
});

test("pauses: every open pull request is asked once, with its reason", async () => {
	const { runs, dir } = nightWith([held, open, merged, { status: "ready-for-review" }]);
	try {
		const asked = await askPerson(dir, AT);
		const expiry = asked.map((p: { expiresAt: string }) => p.expiresAt);
		const run = asked.map((p: { omegaRun: string }) => p.omegaRun);
		assert.deepEqual(asked, [
			{ kind: "approval", id: "pkg-a", reason: "a major version jump", status: "waiting", omega: ["waiting"], at: "2026-12-22T01:00:00.000Z", pullRequest: 7, expiresAt: expiry[0], checkpoint: "pause-checkpoints/pkg-a.json", omegaRun: run[0], expiresMs: 259200000 },
			{ kind: "approval", id: "sonar-b", reason: "the pull request is open and NightTrace may not merge it", status: "waiting", omega: ["waiting"], at: "2026-12-22T01:00:00.000Z", pullRequest: 8, expiresAt: expiry[1], checkpoint: "pause-checkpoints/sonar-b.json", omegaRun: run[1], expiresMs: 259200000 },
		]);
		const left = new Date(expiry[0]).getTime() - Date.now();
		assert.ok(left > approvalMs() - 60000 && left <= approvalMs(), "Omega set the expiry 3 days ahead");
		assert.equal(approvalMs("1"), 86400000);
		assert.equal(approvalMs("zero"), 259200000);
		assert.equal(approvalMs("-2"), 259200000);
		assert.deepEqual(markOverdue(dir), []);
		assert.deepEqual(markOverdue(dir, new Date(Date.now() + approvalMs() + 1000)).map((p: { id: string; overdue: boolean }) => [p.id, p.overdue]), [["pkg-a", true], ["sonar-b", true]]);
		assert.deepEqual(markOverdue(dir, new Date(Date.now() + approvalMs() + 1000)), []);
		assert.deepEqual(await askPerson(dir, AT), []);
		assert.equal(readPauses(dir).length, 2);
		assert.deepEqual(await askPerson(join(runs, "no-such-night")), []);
		assert.deepEqual(readPauses(join(runs, "no-such-night")), []);
	} finally {
		rmSync(runs, { recursive: true, force: true });
	}
});

test("pauses: a merged pull request is approved, a closed one declined, an open one still waits", async () => {
	const { runs, dir } = nightWith([held, open, { id: "pkg-d", status: "ready-for-review", prNumber: 10 }]);
	try {
		await askPerson(dir, AT);
		const settled = await settleApprovals(dir, new Map([["pkg-a", "MERGED"], ["sonar-b", "CLOSED"], ["pkg-d", "OPEN"], ["pkg-z", "MERGED"]]));
		assert.deepEqual(settled.map((p: { id: string; status: string; omega: string[] }) => [p.id, p.status, p.omega]), [["pkg-a", "approved", ["waiting", "succeeded"]], ["sonar-b", "declined", ["waiting", "refused"]]]);
		assert.deepEqual(readPauses(dir).map((p: { status: string }) => p.status), ["approved", "declined", "waiting"]);
		assert.deepEqual(await settleApprovals(dir, new Map([["pkg-a", "MERGED"]])), []);
		assert.deepEqual(await settleApprovals(dir, new Map([["pkg-d", "MERGED"]]), "someone/other-repo"), []);
		assert.equal(readPauses(dir)[2].status, "waiting");
		assert.equal((await askPerson(nightWith([held], "night7", runs).dir, AT, "sam/repo"))[0].repo, "sam/repo");
		assert.equal((await prStatesFromGitHub("")).size, 0);
	} finally {
		rmSync(runs, { recursive: true, force: true });
	}
});

test("pauses: the approvals step asks in this night, answers this night and earlier nights, and writes the night log", async () => {
	const { runs, dir: earlier } = nightWith([held], "night8");
	const { dir } = nightWith([open, merged], "night9", runs);
	process.env.NIGHTTRACE_RUNS_DIR = runs;
	try {
		await askPerson(earlier, AT);
		const first = await createApprovalsTool(dir).execute({}, {} as never);
		assert.deepEqual(first, { status: "ok", asked: 1, answered: 0, overdue: 0 });
		const second = await createApprovalsTool(dir, { prStates: async () => new Map([["pkg-a", "MERGED"], ["sonar-b", "CLOSED"]]) }).execute({}, {} as never);
		assert.deepEqual(second, { status: "ok", asked: 0, answered: 2, overdue: 0 });
		assert.equal(readPauses(earlier)[0].status, "approved");
		assert.equal(readPauses(dir)[0].status, "declined");
		const failing = await createApprovalsTool(dir, { prStates: async () => { throw new Error("gh is gone"); } }).execute({}, {} as never);
		assert.deepEqual(failing, { status: "ok", asked: 0, answered: 0, overdue: 0 });
		const old = nightWith([{ id: "pkg-old", status: "ready-for-review", prNumber: 3 }], "night6", runs).dir;
		await askPerson(old, AT);
		writeFileSync(join(old, PAUSES_FILE), JSON.stringify(readPauses(old).map((p: object) => ({ ...p, expiresAt: "2026-12-01T00:00:00.000Z" }))));
		assert.deepEqual(await createApprovalsTool(dir).execute({}, {} as never), { status: "ok", asked: 0, answered: 0, overdue: 1 });
		assert.match(readFileSync(join(runs, "night-shift.log"), "utf8"), /NightTrace, pkg-old is overdue: its pull request waits for a person since 2026-12-22, longer than Omega's expiry of the approval [(]2026-12-01T00:00:00.000Z[)]/);
		const log = readFileSync(join(runs, "night-shift.log"), "utf8");
		assert.match(log, /NightTrace, sonar-b waits for a person: the pull request is open and NightTrace may not merge it [(]Omega approval step: waiting[)]/);
		assert.match(log, /NightTrace, a person merged the pull request of pkg-a: Omega approval approved [(]succeeded[)]/);
		assert.match(log, /NightTrace, a person closed the pull request of sonar-b: Omega approval declined [(]refused[)]/);
	} finally {
		delete process.env.NIGHTTRACE_RUNS_DIR;
		rmSync(runs, { recursive: true, force: true });
	}
});
