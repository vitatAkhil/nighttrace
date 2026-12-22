/**
 * The Auditor as a step of the night (src/audit-step.ts).
 *   - the settings: on unless switched off, 3 merges a round, revert pull requests off
 *   - the tool never stops the night: off, no target and an error all give a status
 *   - a merge that should be undone is written to Omega's memory once; without the setting no pull request is opened
 *   - with the setting, a pull request that undoes the merge is opened once, on a branch the Reviewer never merges
 *   - the Auditor may push a revert branch and open a pull request, and may never merge
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "nighttrace-audit-step-"));
process.env.NIGHTTRACE_RUNS_DIR = join(dir, "runs");
process.env.NIGHTTRACE_LESSONS_DIR = join(dir, "lessons");

const { AUDIT_TOOL, auditMax, auditRound, auditorOn, createAuditTool, findingOf, proposeRevert, rememberFinding, revertBranch, revertsOn } = await import("../dist/audit-step.js");
const { decide, decisions, readAudit } = await import("../dist/access.js");
const { readEffects } = await import("../dist/effects.js");
const { jobIdOfBranch } = await import("../dist/agents/auditor.js");
const { emptyChecks } = await import("../dist/merge-checks.js");

const NL = String.fromCharCode(10);
const SHA = (letter: string) => letter.repeat(40);
const diffOf = (file: string, removed: string, added: string) => [`diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`, "@@ -6 +6 @@", `-${removed}`, `+${added}`, ""].join(NL);
const COMMENT = diffOf("lib/a.js", "  // old words", "  // new words");
const SWALLOW = diffOf("test/helpers/scripts/default-rejections.js", "  Promise.reject(new Error('on purpose'));", "  Promise.reject(new Error('on purpose')).catch(() => {});");
const LESSON = { title: "A test script's rejection is swallowed", why: "it swallows a rejection that the test script raises on purpose", match: { files: "^test/", removed: "Promise[.]reject[(]", added: "Promise[.]reject[(].*[)][.]catch[(]" }, controls: [diffOf("lib/t.js", "  Promise.reject(e);", "  Promise.reject(e).catch(() => {});"), diffOf("test/a.test.js", "  Promise.reject(e);", "  await assert.rejects(Promise.reject(e));")] };
const FAIL = (detail: string) => async () => ({ state: "FAIL", detail });

type Call = { prog: string; args: string[] };

function tools(answers: Record<string, { exitCode: number; stdout?: string }>) {
	const calls: Call[] = [];
	const run = (async (prog: string, args: string[]) => {
		calls.push({ prog, args });
		const hit = Object.keys(answers).find((key) => args.join(" ").startsWith(key));
		return { exitCode: 1, stdout: "", stderr: "", ...(hit ? answers[hit] : {}) };
	}) as never;
	return { run, calls, said: (start: string) => calls.filter((call) => call.args.join(" ").startsWith(start)).length };
}

const noNetwork = (async () => { throw new Error("no network"); }) as unknown as typeof fetch;
const GIT_OK = { "symbolic-ref": { exitCode: 0, stdout: "origin/master" }, "worktree": { exitCode: 0 }, "rev-list": { exitCode: 0, stdout: `${SHA("7")} ${SHA("1")} ${SHA("2")}` }, "revert": { exitCode: 0 }, "push": { exitCode: 0 }, "pr create": { exitCode: 0, stdout: "https://github.com/vitatAkhil/winston/pull/14" } };

function parts(run: unknown, more: object = {}) {
	return { repo: "vitatAkhil/winston", projectKey: "vitatAkhil_winston", git: "git", gh: "gh", run, fetchFn: noNetwork, merged: [{ number: 7, title: "seven", jobId: "pkg-seven", mergeSha: SHA("7") }], max: 3, reverts: false, ...more };
}

const log = () => readFileSync(join(dir, "runs", "night-shift.log"), "utf8");

test("audit step: the settings", () => {
	assert.deepEqual([auditorOn(undefined), auditorOn("on"), auditorOn("off")], [true, true, false]);
	assert.deepEqual([revertsOn(undefined), revertsOn("off"), revertsOn("yes"), revertsOn("on")], [false, false, false, true]);
	assert.deepEqual([auditMax(undefined), auditMax("5"), auditMax("0"), auditMax("21"), auditMax("2.5"), auditMax("many")], [3, 5, 3, 3, 3, 3]);
	assert.equal(revertBranch(2), "nighttrace-revert/pr-2");
	// The Reviewer only looks at branches of jobs, and a revert branch is not one
	assert.equal(jobIdOfBranch(revertBranch(2)), "");
	assert.equal(AUDIT_TOOL, "audit-merges");
});

test("audit step: the Auditor may push a revert branch and open a pull request, and may never merge", () => {
	const may = (action: string, resource: string) => decide("Auditor", action, resource, "x", "job").decision;
	assert.deepEqual([may("push", "branch"), may("open", "pull-request")], ["allow", "allow"]);
	assert.deepEqual([may("merge", "pull-request"), may("change", "branch"), may("close", "pull-request")], ["deny", "deny", "deny"]);
});

test("audit step: the tool never stops the night", async () => {
	const nightDir = join(dir, "runs", "night-tool");
	mkdirSync(nightDir, { recursive: true });
	let rounds = 0;
	const toolOf = (round: unknown) => createAuditTool(nightDir, round as never) as unknown as { name: string; execute: (input: object) => Promise<{ status: string }> };
	const ok = toolOf(async () => { rounds++; return { status: "ok", audited: 2 }; });
	assert.equal(ok.name, "audit-merges");
	assert.deepEqual(await ok.execute({}), { status: "skipped" });
	writeFileSync(join(nightDir, "state.json"), JSON.stringify({ target: "/fork" }));
	assert.deepEqual(await ok.execute({}), { status: "ok", audited: 2 });
	process.env.NIGHT_AUDITOR = "off";
	assert.deepEqual(await ok.execute({}), { status: "off" });
	delete process.env.NIGHT_AUDITOR;
	assert.equal(rounds, 1);
	assert.deepEqual(await toolOf(async () => { throw new Error("gh is gone"); }).execute({}), { status: "error" });
	assert.ok(log().includes("the audit stopped with an error, and the night goes on: gh is gone"));
});

test("audit step: a merge that should be undone is remembered once, and no pull request is opened without the setting", async () => {
	const nightDir = join(dir, "runs", "night-off");
	const t = tools({ "diff -U0": { exitCode: 0, stdout: COMMENT }, ...GIT_OK });
	let asked = 0;
	const result = await auditRound(nightDir, "/home/x/winston", parts(t.run, { ask: () => async () => { asked++; return ""; } }));
	assert.deepEqual(result, { status: "ok", audited: 1, sound: 0, suspect: 0, bad: 1, unknown: 0, reverts: 0, proposals: 0 });
	assert.deepEqual([t.said("push"), t.said("pr create"), t.said("revert"), t.said("worktree")], [0, 0, 0, 0]);
	assert.ok(log().includes("vitatAkhil/winston #7 should be undone. No pull request is opened for that (NIGHT_AUDIT_REVERTS is not on): a person decides"));
	// A rule of today already stops such a change, so Tirion is not asked for a lesson
	assert.equal(asked, 0);
	assert.ok(log().includes("vitatAkhil/winston #7: lesson already covered, a rule of today already stops it: it changes no code, only comments"));

	const memory = JSON.parse(readFileSync(join(dir, "runs", "memory.json"), "utf8"));
	const records = (Array.isArray(memory) ? memory : memory.records ?? Object.values(memory)).filter((record: { tags?: string[] }) => record.tags?.includes("lesson"));
	assert.equal(records.length, 1);
	assert.deepEqual([records[0].workspaceId, records[0].tags, records[0].metadata.pr, records[0].metadata.night, records[0].metadata.verdict], ["winston", ["lesson", "pr-7"], 7, "night-off", "BAD"]);
	assert.match(records[0].content, /^night-off: the merged pull request #7 [(]seven[)] should be undone[.] guards: /);
	const audit = { repo: "vitatAkhil/winston", pr: 7, jobId: "pkg-seven", mergeSha: SHA("7"), title: "seven", checks: emptyChecks(), verdict: "BAD", needsRevert: true, tries: 1, auditedAt: "" };
	assert.equal(await rememberFinding(nightDir, "/home/x/winston", audit), false);
	assert.equal(await rememberFinding(nightDir, "/home/x/winston", { ...audit, pr: 8 }), true);
	assert.equal(findingOf(audit), "");
	// SonarQube could not be asked, so the audit comes back in the next round; its finding is acted on only once
	assert.equal((await auditRound(nightDir, "/home/x/winston", parts(t.run))).audited, 1);
	assert.equal(log().split("vitatAkhil/winston #7 should be undone").length - 1, 1);
});

test("audit step: with the setting, the undo is proposed once, on a branch of its own, and a lesson is proposed", async () => {
	const nightDir = join(dir, "runs", "night-on");
	const t = tools({ "diff -U0": { exitCode: 0, stdout: SWALLOW }, ...GIT_OK });
	const weak = { testsReach: FAIL("no test reaches the changed file"), purpose: FAIL("the script no longer raises its rejection") };
	const prompts: string[] = [];
	const ask = (pr: number) => async (prompt: string) => { prompts.push(`${pr}: ${prompt}`); return JSON.stringify(LESSON); };
	const result = await auditRound(nightDir, "/home/x/winston", parts(t.run, { reverts: true, ask, ...weak }));
	assert.deepEqual(result, { status: "ok", audited: 1, sound: 0, suspect: 1, bad: 0, unknown: 0, reverts: 1, proposals: 1 });

	const git = t.calls.filter((call) => call.prog === "git").map((call) => call.args.join(" "));
	const tree = `${nightDir}/audit-tree/revert-7`;
	assert.ok(git.includes(`worktree add --force -B nighttrace-revert/pr-7 ${tree} origin/master`));
	// A merge commit with two parents is undone against its first parent
	assert.ok(git.includes(`revert --no-edit -m 1 ${SHA("7")}`));
	assert.ok(git.includes("push origin nighttrace-revert/pr-7:nighttrace-revert/pr-7"));
	assert.equal(git.filter((line) => line === `worktree remove --force ${tree}`).length, 2);
	const created = t.calls.find((call) => call.prog === "gh")?.args ?? [];
	assert.deepEqual(created.slice(0, 9), ["pr", "create", "--repo", "vitatAkhil/winston", "--base", "master", "--head", "nighttrace-revert/pr-7", "--title"]);
	assert.equal(created[9], "Undo #7: seven");
	assert.ok(created[11].includes("A person decides: NightTrace never merges this pull request.") && created[11].includes("purpose: the script no longer raises its rejection"));
	// Nothing is ever merged by the Auditor
	assert.equal(t.calls.some((call) => call.args.includes("merge")), false);
	assert.ok(log().includes("vitatAkhil/winston #7: revert proposed: https://github.com/vitatAkhil/winston/pull/14"));

	// The decisions are in Omega's audit log, and the action is in the side-effect ledger
	const mine = decisions(readAudit(nightDir)).filter((d: { actor: string }) => d.actor === "Auditor");
	assert.deepEqual(mine.map((d: { action: string; resource: string; id: string; decision: string }) => [d.action, d.resource, d.id, d.decision]), [["open", "pull-request", "nighttrace-revert/pr-7", "allow"], ["push", "branch", "nighttrace-revert/pr-7", "allow"]]);
	assert.deepEqual(readEffects(nightDir).map((effect: { job: string; stage: string }) => [effect.job, effect.stage]), [["revert-pr-7", "revert-pr"]]);

	// The lesson: Tirion was asked about this merge, the proof passed, and the proposal waits for a person
	assert.equal(prompts.length, 1);
	assert.ok(prompts[0].startsWith("7: NightTrace merged the change below, and it was wrong."));
	const proposal = JSON.parse(readFileSync(join(nightDir, "lesson-proposals", "winston-pr7.json"), "utf8"));
	assert.deepEqual([proposal.id, proposal.learnedFrom, proposal.acceptedBy], ["L001", { repo: "vitatAkhil/winston", pr: 7, night: "night-on" }, undefined]);
	assert.equal(existsSync(join(dir, "lessons")), false);

	// After a restart the same undo is not proposed again
	const audit = { repo: "vitatAkhil/winston", pr: 7, jobId: "pkg-seven", mergeSha: SHA("7"), title: "seven", checks: emptyChecks(), verdict: "SUSPECT", needsRevert: true, tries: 1, auditedAt: "" };
	const again = tools(GIT_OK);
	assert.equal(await proposeRevert(audit, { nightDir, target: "/home/x/winston", repo: "vitatAkhil/winston", git: "git", gh: "gh", run: again.run }), "no revert: it was proposed before");
	assert.equal(again.calls.length, 0);
});

test("audit step: an undo that cannot be made cleanly is left for a person", async () => {
	const audit = (pr: number) => ({ repo: "vitatAkhil/winston", pr, jobId: "pkg-x", mergeSha: SHA("a"), title: "t", checks: emptyChecks(), verdict: "BAD", needsRevert: true, tries: 1, auditedAt: "" });
	const deps = (run: unknown, night: string) => ({ nightDir: join(dir, "runs", night), target: "/home/x/winston", repo: "vitatAkhil/winston", git: "git", gh: "gh", run: run as never });
	const conflict = tools({ ...GIT_OK, "rev-list": { exitCode: 0, stdout: `${SHA("a")} ${SHA("1")}` }, "revert": { exitCode: 1 } });
	assert.equal(await proposeRevert(audit(1), deps(conflict.run, "night-x")), "no revert: the merge cannot be undone cleanly, so a person must do it");
	// A commit with one parent is undone without -m, and nothing is pushed after a conflict
	assert.equal(conflict.said(`revert --no-edit ${SHA("a")}`), 1);
	assert.deepEqual([conflict.said("push"), conflict.said("pr create"), conflict.said("worktree remove")], [0, 0, 2]);
	assert.equal(await proposeRevert(audit(2), deps(tools({ "symbolic-ref": { exitCode: 1 } }).run, "night-x")), "no revert: a copy of the repository could not be made");
	assert.equal(await proposeRevert(audit(3), deps(tools({ ...GIT_OK, "push": { exitCode: 1 } }).run, "night-x")), "no revert: the branch could not be pushed");
	assert.equal(await proposeRevert(audit(4), deps(tools({ ...GIT_OK, "pr create": { exitCode: 1 } }).run, "night-x")), "no revert: the pull request could not be opened");
	rmSync(dir, { recursive: true, force: true });
});
