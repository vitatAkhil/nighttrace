/**
 * Recovery of an approval, end to end (src/pauses.ts, src/pause-run.ts, src/verify-omega.ts).
 *
 *   1. Three pull requests wait for a person. A first process asks for them and is killed (SIGKILL) while it
 *      asks for the second: Omega already holds that approval, but it is not in pauses.json yet.
 *   2. The night starts again and asks for what is missing. Nothing is asked twice.
 *   3. A person merges one pull request and closes another. The answers resume the two waiting Omega runs
 *      from their checkpoints, also the one that was created before the kill.
 *   4. npm run verify reads it all back: the pauses, the receipts, and the job steps.
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { PAUSES_FILE, createApprovalsTool, idlePause, readPauses } = await import("../dist/pauses.js");
const { PAUSE_CHECKPOINTS_DIR, resumeApproval } = await import("../dist/pause-run.js");
const { createReceiptsTool } = await import("../dist/receipts.js");
const { runJobWorkflow } = await import("../dist/job-workflow.js");
const { checkJobJournal, checkReceipts, verifyNight } = await import("../dist/verify.js");
const { checkPauses, jobOfRun, missingJobSteps } = await import("../dist/verify-omega.js");

const REPO = "example/repo";
const CARDS = [
	{ id: "pkg-a", kind: "package-update", status: "ready-for-review", prNumber: 7, holdReason: "a major version jump" },
	{ id: "sonar-b", kind: "issue-fix", status: "ready-for-review", prNumber: 8 },
	{ id: "sonar-c", kind: "issue-fix", status: "ready-for-review", prNumber: 9 },
];
type Kept = { id: string; status: string; omega: string[]; checkpoint: string; omegaRun: string; resumed?: boolean };
const kept = (nightDir: string): Kept[] => readPauses(nightDir).filter((p: { kind: string }) => p.kind === "approval");
const states = (list: [string, string][]) => async () => new Map(list);

/** A runs folder with one night that has the three cards. */
function night() {
	const runs = mkdtempSync(join(tmpdir(), "nighttrace-recovery-"));
	const nightDir = join(runs, "night9");
	mkdirSync(join(nightDir, "jobs"), { recursive: true });
	for (const card of CARDS) writeFileSync(join(nightDir, "jobs", `${card.id}.job.json`), JSON.stringify(card));
	return { runs, nightDir };
}

test("recovery: a kill while the night asks a person, a new start, a merge and a close by the person, and verify", async () => {
	const { runs, nightDir } = night();
	process.env.NIGHTTRACE_RUNS_DIR = runs;
	process.env.TARGET_REPO = REPO;
	try {
		// 1. The first start is a process of its own. It is killed while it asks for the second pull request.
		const first = spawnSync(process.execPath, ["--test-name-pattern", "never", import.meta.filename], { env: { ...process.env, RECOVERY_KILL_DIR: nightDir }, encoding: "utf8" });
		assert.equal(first.signal, "SIGKILL");
		assert.deepEqual(kept(nightDir).map((p) => [p.id, p.status]), [["pkg-a", "waiting"]], "the approval asked before the kill was saved at once");
		assert.equal(existsSync(join(nightDir, PAUSE_CHECKPOINTS_DIR, "sonar-b.json")), true, "Omega held the second approval already");
		const firstRun = kept(nightDir)[0].omegaRun;

		// 2. The night starts again: the two missing approvals are asked, the first one is not asked again.
		const again = await createApprovalsTool(nightDir, { prStates: states([]) }).execute({}, {} as never);
		assert.deepEqual(again, { status: "ok", asked: 2, answered: 0, overdue: 0 });
		assert.deepEqual(kept(nightDir).map((p) => [p.id, p.status, p.omega]), [["pkg-a", "waiting", ["waiting"]], ["sonar-b", "waiting", ["waiting"]], ["sonar-c", "waiting", ["waiting"]]]);
		assert.equal(kept(nightDir)[0].omegaRun, firstRun, "the approval from before the kill keeps its Omega run");
		assert.equal(checkPauses("night9", nightDir).result, "PASS");

		// 3. A person merges pkg-a and closes sonar-b. sonar-c stays open.
		const decided = await createApprovalsTool(nightDir, { prStates: states([["pkg-a", "MERGED"], ["sonar-b", "CLOSED"], ["sonar-c", "OPEN"]]) }).execute({}, {} as never);
		assert.deepEqual(decided, { status: "ok", asked: 0, answered: 2, overdue: 0 });
		assert.deepEqual(kept(nightDir).map((p) => [p.id, p.status, p.omega, p.resumed]), [
			["pkg-a", "approved", ["waiting", "succeeded"], true],
			["sonar-b", "declined", ["waiting", "refused"], true],
			["sonar-c", "waiting", ["waiting"], undefined],
		]);
		const log = readFileSync(join(runs, "night-shift.log"), "utf8");
		assert.match(log, /a person merged the pull request of pkg-a: Omega approval approved [(]succeeded[)], by resuming the waiting Omega run from its checkpoint/);
		assert.match(log, /a person closed the pull request of sonar-b: Omega approval declined [(]refused[)], by resuming the waiting Omega run from its checkpoint/);

		// 4. Receipts for the three ended jobs, and verify reads the night back.
		assert.deepEqual(await createReceiptsTool(nightDir).execute({}, {} as never), { status: "ok", saved: 3, total: 3 });
		assert.equal((await checkReceipts("night9", nightDir)).result, "PASS");
		const pauses = checkPauses("night9", nightDir);
		assert.equal(pauses.result, "PASS");
		assert.equal(pauses.detail, "3 approval(s): 1 waiting, 1 approved, 1 declined; 3 with the Omega checkpoint that the answer resumes, 2 answered by resuming it; 0 wait(s) between rounds");
		const names = (await verifyNight(runs, "night9")).map((c: { name: string; result: string }) => `${c.name}: ${c.result}`);
		assert.ok(names.includes("Omega proof receipts: PASS") && names.includes("Omega pauses: PASS"), names.join(", "));

		// A checkpoint that was changed or lost after the night fails the check.
		const file = join(nightDir, kept(nightDir)[2].checkpoint);
		const saved = JSON.parse(readFileSync(file, "utf8"));
		writeFileSync(file, JSON.stringify({ ...saved, workflowRunId: "another-run" }));
		assert.match(checkPauses("night9", nightDir).detail, /sonar-c: pause-checkpoints.sonar-c.json is not the waiting Omega run of this approval/);
		rmSync(file);
		const lost = checkPauses("night9", nightDir);
		assert.equal(lost.result, "FAIL");
		assert.match(lost.detail, /sonar-c: the Omega checkpoint pause-checkpoints.sonar-c.json cannot be read/);
	} finally {
		delete process.env.NIGHTTRACE_RUNS_DIR;
		delete process.env.TARGET_REPO;
		rmSync(runs, { recursive: true, force: true });
	}
});

test("recovery: an approval without a checkpoint is answered by a new Omega run, and an answer that does not fit its state fails verify", async () => {
	const { runs, nightDir } = night();
	process.env.NIGHTTRACE_RUNS_DIR = runs;
	process.env.TARGET_REPO = REPO;
	try {
		await createApprovalsTool(nightDir, { prStates: states([]) }).execute({}, {} as never);
		// pkg-a loses its checkpoint, as an approval of a night before this change has none
		const all = readPauses(nightDir).map((p: { id: string }) => (p.id === "pkg-a" ? { ...p, checkpoint: undefined, omegaRun: undefined } : p));
		writeFileSync(join(nightDir, PAUSES_FILE), JSON.stringify(all));
		assert.equal(await resumeApproval(nightDir, { reason: "x" }, true), undefined);
		assert.equal(await resumeApproval(nightDir, { reason: "x", checkpoint: "pause-checkpoints/none.json" }, true), undefined);
		await createApprovalsTool(nightDir, { prStates: states([["pkg-a", "MERGED"]]) }).execute({}, {} as never);
		const first = kept(nightDir)[0];
		assert.deepEqual([first.status, first.omega, first.resumed], ["approved", ["waiting", "succeeded"], false]);
		assert.equal(checkPauses("night9", nightDir).result, "PASS");
		writeFileSync(join(nightDir, PAUSES_FILE), JSON.stringify(readPauses(nightDir).map((p: { id: string }) => (p.id === "pkg-a" ? { ...p, status: "declined" } : p))));
		const wrong = checkPauses("night9", nightDir);
		assert.equal(wrong.result, "FAIL");
		assert.match(wrong.detail, /pkg-a is declined but Omega's last answer is succeeded/);
	} finally {
		delete process.env.NIGHTTRACE_RUNS_DIR;
		delete process.env.TARGET_REPO;
		rmSync(runs, { recursive: true, force: true });
	}
});

test("recovery: a wait that a stop of the process cut off is marked interrupted by the next wait", async () => {
	const { runs, nightDir } = night();
	try {
		let stop = true;
		const sleep = async () => { if (stop) throw new Error("the process stopped here"); };
		await assert.rejects(idlePause(nightDir, 1, 60000, sleep));
		assert.deepEqual(readPauses(nightDir).map((p: { id: string; status: string }) => [p.id, p.status]), [["round-1", "waiting"]]);
		stop = false;
		await idlePause(nightDir, 2, 60000, sleep);
		assert.deepEqual(readPauses(nightDir).map((p: { id: string; status: string }) => [p.id, p.status]), [["round-1", "interrupted"], ["round-2", "resumed"]]);
		assert.equal(checkPauses("night9", nightDir).detail, "0 approval(s): 0 waiting, 0 approved, 0 declined; 0 with the Omega checkpoint that the answer resumes, 0 answered by resuming it; 2 wait(s) between rounds");
	} finally {
		rmSync(runs, { recursive: true, force: true });
	}
});

test("verify: a job step that the state says is done but that has no journal record fails the job workflow check", async () => {
	const { runs, nightDir } = night();
	process.env.NIGHTTRACE_RUNS_DIR = runs;
	try {
		await runJobWorkflow({ nightDir, jobId: "sonar-b", steps: ["branch", "fix", "test"], runStep: async () => true });
		await runJobWorkflow({ nightDir, jobId: "pkg-a", steps: ["branch", "fix"], runStep: async (step: string) => step !== "fix" });
		const state = (jobs: object) => writeFileSync(join(nightDir, "state.json"), JSON.stringify({ jobs }));
		state({ "sonar-b": { lastStep: "test" }, "pkg-a": { lastStep: "branch" }, "sonar-c": {} });
		const good = await checkJobJournal("night9", nightDir);
		assert.equal(good.result, "PASS");
		assert.match(good.detail, /; every job step that the saved state says is done has a record$/);
		state({ "sonar-b": { lastStep: "guard" }, "pkg-a": { lastStep: "branch" }, "sonar-c": { lastStep: "branch" } });
		const bad = await checkJobJournal("night9", nightDir);
		assert.equal(bad.result, "FAIL");
		assert.match(bad.detail, /; no record for 2 done job step[(]s[)]: sonar-b:guard, sonar-c:branch$/);
		assert.deepEqual(missingJobSteps("night9", join(runs, "no-such-night"), []), []);
		assert.equal(jobOfRun("night9", "night9-job-sonar-AaKO-12-1797"), "sonar-AaKO-12");
		assert.equal(jobOfRun("night9", "other"), "other");
	} finally {
		delete process.env.NIGHTTRACE_RUNS_DIR;
		rmSync(runs, { recursive: true, force: true });
	}
});

// The first start of the recovery test: this file run as a process of its own. It is killed at the second approval,
// after Omega holds it and before it is saved.
if (process.env.RECOVERY_KILL_DIR) {
	let asked = 0;
	const now = () => {
		asked++;
		if (asked === 2) process.kill(process.pid, "SIGKILL");
		return new Date();
	};
	await createApprovalsTool(process.env.RECOVERY_KILL_DIR, { prStates: async () => new Map(), now }).execute({}, {} as never);
}
