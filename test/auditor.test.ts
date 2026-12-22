/**
 * The Auditor (src/agents/auditor.ts).
 *   - it reads the merges NightTrace made, and no others
 *   - a merge whose SonarQube issue is still open comes out BAD
 *   - a restart keeps the checks that were finished
 *   - an error in one audit does not stop the others
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { analysisCovers, auditMerges, auditOne, forkOf, jobIdOfBranch, listMerged, mergedDiff } = await import("../dist/agents/auditor.js");
const { findAudit, readAudits } = await import("../dist/merge-checks.js");

const NL = String.fromCharCode(10);
const SHA = (letter: string) => letter.repeat(40);
const CODE = ["diff --git a/lib/a.js b/lib/a.js", "--- a/lib/a.js", "+++ b/lib/a.js", "@@ -6 +6 @@", "-  return a == b;", "+  return a === b;", ""].join(NL);

type Call = { prog: string; args: string[] };

/** git and gh that answer from a table, and remember what was asked. */
function tools(answers: Record<string, { exitCode: number; stdout: string }>) {
	const calls: Call[] = [];
	const run = async (prog: string, args: string[]) => {
		calls.push({ prog, args });
		const hit = Object.keys(answers).find((key) => args.join(" ").startsWith(key));
		return { exitCode: 1, stdout: "", stderr: "", ...(hit ? answers[hit] : {}) };
	};
	return { run, calls };
}

/** SonarQube: one status per issue key, and how often it was asked. */
function sonar(statuses: Record<string, string>) {
	const asked: string[] = [];
	const fetchFn = (async (url: string) => {
		const key = String(url).split("issues=")[1] ?? "";
		asked.push(key);
		if (statuses[key] === "throw") throw new Error("no network");
		return { ok: true, status: 200, json: async () => ({ issues: [{ status: statuses[key], resolution: statuses[key] === "CLOSED" ? "FIXED" : undefined }] }) };
	}) as unknown as typeof fetch;
	return { fetchFn, asked };
}

const GREEN = { snapshot: { analysedSha: SHA("f"), newCode: { status: "OK", conditions: [] } }, reason: "" };
const PRS = [{ number: 7, title: "seven", jobId: "sonar-K7", mergeSha: SHA("7") }, { number: 6, title: "six", jobId: "sonar-K6", mergeSha: SHA("6") }];

function deps(dir: string, run: unknown, fetchFn: unknown, more: object = {}) {
	return { target: "/fork", repo: "vitatAkhil/ws", projectKey: "vitatAkhil_ws", nightDir: dir, lessons: [], run, git: "git", fetchFn, now: () => new Date("2026-12-22T10:00:00Z"), ...more };
}

test("auditor: it reads the merges NightTrace made, and no others", async () => {
	assert.equal(jobIdOfBranch("nighttrace/sonar-K1"), "sonar-K1");
	assert.equal(jobIdOfBranch("nighttrace-revert/pr-2"), "");
	assert.equal(jobIdOfBranch("fix/typo"), "");
	const rows = [
		{ number: 5, title: "five", headRefName: "nighttrace/pkg-async", mergeCommit: { oid: SHA("5") } },
		{ number: 9, title: "nine", headRefName: "nighttrace/sonar-K9", mergeCommit: { oid: SHA("9") } },
		{ number: 8, title: "by a person", headRefName: "fix/typo", mergeCommit: { oid: SHA("8") } },
		{ number: 4, title: "a revert", headRefName: "nighttrace-revert/pr-2", mergeCommit: { oid: SHA("4") } },
		{ number: 3, title: "no commit", headRefName: "nighttrace/sonar-K3" },
	];
	const gh = tools({ "pr list --repo vitatAkhil/ws --state merged": { exitCode: 0, stdout: JSON.stringify(rows) } });
	assert.deepEqual(await listMerged("vitatAkhil/ws", gh.run, "gh"), [{ number: 9, title: "nine", jobId: "sonar-K9", mergeSha: SHA("9") }, { number: 5, title: "five", jobId: "pkg-async", mergeSha: SHA("5") }]);
	assert.deepEqual(await listMerged("vitatAkhil/ws", gh.run, ""), []);
	assert.deepEqual(await listMerged("vitatAkhil/ws", tools({}).run, "gh"), []);
	assert.deepEqual(await listMerged("vitatAkhil/ws", tools({ "pr list": { exitCode: 0, stdout: "not json" } }).run, "gh"), []);

	const git = tools({ "diff -U0": { exitCode: 0, stdout: CODE }, [`merge-base --is-ancestor ${SHA("6")}`]: { exitCode: 0, stdout: "" }, "merge-base --is-ancestor b": { exitCode: 128, stdout: "" }, "remote get-url origin": { exitCode: 0, stdout: "https://github.com/vitatAkhil/ws.git" + NL } });
	assert.equal(await mergedDiff({ target: "/fork", run: git.run, git: "git" }, SHA("6")), CODE);
	assert.deepEqual(git.calls[0].args, ["diff", "-U0", `${SHA("6")}^`, SHA("6")]);
	assert.equal(await mergedDiff({ target: "/fork", run: tools({}).run, git: "git" }, SHA("6")), undefined);
	assert.equal(await analysisCovers({ target: "/fork", run: git.run, git: "git" }, SHA("6"), SHA("f")), true);
	assert.equal(await analysisCovers({ target: "/fork", run: git.run, git: "git" }, SHA("7"), SHA("f")), false);
	assert.equal(await analysisCovers({ target: "/fork", run: git.run, git: "git" }, "b", SHA("f")), undefined);
	assert.equal(await analysisCovers({ target: "/fork", run: git.run, git: "git" }, SHA("6"), undefined), undefined);
	assert.equal(await forkOf("/fork", git.run, "git"), "vitatAkhil/ws");
	assert.equal(await forkOf("/fork", tools({ "remote get-url origin": { exitCode: 0, stdout: "https://github.com/websockets/ws.git" } }).run, "git"), "");
	assert.equal(await forkOf("/fork", git.run, ""), "");
});

test("auditor: a merge whose SonarQube issue is still open comes out BAD, a closed one stays UNKNOWN until every check ran", async () => {
	const dir = mkdtempSync(join(tmpdir(), "nighttrace-auditor-"));
	const git = tools({ "diff -U0": { exitCode: 0, stdout: CODE }, "merge-base --is-ancestor": { exitCode: 0, stdout: "" } });
	const sq = sonar({ K7: "OPEN", K6: "CLOSED" });
	const bad = await auditOne(PRS[0], deps(dir, git.run, sq.fetchFn), GREEN);
	assert.deepEqual([bad.verdict, bad.needsRevert, bad.tries, bad.auditedAt], ["BAD", true, 1, "2026-12-22T10:00:00.000Z"]);
	assert.deepEqual([bad.checks.guards.state, bad.checks.issueClosed.state, bad.checks.mainGate.state, bad.checks.testsReach.detail], ["PASS", "FAIL", "PASS", "this check was not part of this run"]);
	const open = await auditOne(PRS[1], deps(dir, git.run, sq.fetchFn), GREEN);
	assert.deepEqual([open.verdict, open.needsRevert, open.checks.issueClosed.state], ["UNKNOWN", false, "PASS"]);
	// With the two later checks the same merge is SOUND
	rmSync(join(dir, "merge-audit.json"));
	const pass = async () => ({ state: "PASS", detail: "ok" });
	const sound = await auditOne(PRS[1], deps(dir, git.run, sq.fetchFn, { testsReach: pass, purpose: pass }), GREEN);
	assert.equal(sound.verdict, "SOUND");
	assert.equal(findAudit(dir, "vitatAkhil/ws", 6).verdict, "SOUND");
	rmSync(dir, { recursive: true, force: true });
});

test("auditor: a restart keeps the checks that were finished and runs only the others", async () => {
	const dir = mkdtempSync(join(tmpdir(), "nighttrace-auditor-"));
	const git = tools({ "diff -U0": { exitCode: 0, stdout: CODE }, "merge-base --is-ancestor": { exitCode: 0, stdout: "" } });
	const sq = sonar({ K6: "CLOSED" });
	let reach = 0;
	// The first round ends in the break test: it throws, as a killed check would leave it
	const first = await auditOne(PRS[1], deps(dir, git.run, sq.fetchFn, { testsReach: async () => { reach++; throw new Error("killed"); } }), GREEN);
	assert.deepEqual([first.checks.issueClosed.state, first.checks.testsReach.state, first.checks.testsReach.detail], ["PASS", "NOT_RUN", "the check failed with an error: killed"]);
	assert.equal(sq.asked.length, 1);
	const pass = async () => { reach++; return { state: "PASS", detail: "the tests reach lib/a.js" }; };
	const second = await auditOne(PRS[1], deps(dir, git.run, sq.fetchFn, { testsReach: pass, purpose: pass }), GREEN);
	assert.deepEqual([second.verdict, second.tries, reach], ["SOUND", 2, 3]);
	// SonarQube was not asked again: check 2 was already finished
	assert.equal(sq.asked.length, 1);
	// A finished audit is not touched again
	const third = await auditOne(PRS[1], deps(dir, git.run, sq.fetchFn, { testsReach: pass, purpose: pass }), GREEN);
	assert.deepEqual([third.tries, reach, readAudits(dir).length], [2, 3, 1]);
	rmSync(dir, { recursive: true, force: true });
});

test("auditor: an error in one audit does not stop the others, and after three tries it is left alone", async () => {
	const dir = mkdtempSync(join(tmpdir(), "nighttrace-auditor-"));
	const before = process.env.NIGHTTRACE_RUNS_DIR;
	process.env.NIGHTTRACE_RUNS_DIR = dir;
	const answers = { "diff -U0": { exitCode: 0, stdout: CODE }, "merge-base --is-ancestor": { exitCode: 0, stdout: "" } };
	let n = 0;
	const run = async (prog: string, args: string[]) => {
		if (args[0] === "diff" && n++ === 0) throw new Error("git fell over");
		return tools(answers).run(prog, args);
	};
	const main = (async (url: string) => (String(url).includes("issues=") ? sonar({ K6: "OPEN", K7: "OPEN" }).fetchFn(url) : { ok: false, status: 500, json: async () => ({}) })) as unknown as typeof fetch;
	const done = await auditMerges(deps(dir, run, main), PRS, 3);
	assert.deepEqual(done.map((a: { pr: number }) => a.pr), [6]);
	assert.equal(done[0].checks.mainGate.state, "NOT_RUN");
	// Only as many as asked, and none that is finished
	for (let i = 0; i < 4; i++) await auditMerges(deps(dir, tools(answers).run, main), PRS, 1);
	const seven = findAudit(dir, "vitatAkhil/ws", 7);
	assert.ok(seven.tries <= 3 && findAudit(dir, "vitatAkhil/ws", 6).tries <= 3);
	assert.deepEqual(await auditMerges(deps(dir, tools(answers).run, main), [], 3), []);
	if (before === undefined) delete process.env.NIGHTTRACE_RUNS_DIR;
	else process.env.NIGHTTRACE_RUNS_DIR = before;
	rmSync(dir, { recursive: true, force: true });
});
