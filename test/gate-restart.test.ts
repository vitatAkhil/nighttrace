/**
 * Restart safety in the gate step: a kill at any point of a gate fix never lets old test runs vouch for a newer commit.
 *
 * Each test builds what a kill leaves on disk at one point (the target's git state and state.json, with the
 * job at its gate step and 3 passing test runs saved for commit A), starts the Checker again, and checks:
 *   - kill during the gate fix, and after its tests but before its commit: the uncommitted changes go to git's
 *     stash and the gate fix starts again; the new commit gets its own 3 test runs
 *   - kill after the commit but before the push, and after the push but before SonarQube's new analysis:
 *     the tests and the guard run again on the new commit, which is pushed, before any evidence is kept
 *   - when those tests fail, the job gives up: no evidence, no merge
 *   - a gate fix that cannot be pushed: the job gives up at once, with no evidence and no merge
 *   - the re-check of a waiting PR keeps evidence and merges only when the test runs are for the PR's latest commit
 * Hermetic: fake tirion, gh and npm, a local bare repo as the fork, and a fake SonarCloud.
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const runsDir = join(tmpdir(), `nightcrew-gate-restart-${Date.now()}-${Math.random().toString(36).slice(2)}`);
mkdirSync(runsDir, { recursive: true });
process.env.NIGHTTRACE_RUNS_DIR = runsDir;
process.env.AUTO_MERGE = "low-risk";
process.env.NIGHTTRACE_RETRY_WAIT_MS = "10";
process.env.NIGHTTRACE_GATE_MAX_MS = "2000";
process.env.NIGHTTRACE_GATE_POLL_MS = "20";
delete process.env.SONAR_PROJECT_KEY;

const { createJobsTool } = await import("../dist/agents/jobs.js");
const { reCheckGates } = await import("../dist/night.js");
const { testedMismatch } = await import("../dist/exact-sha.js");
const { verifiedByEvidence } = await import("../dist/evidence.js");

const FORK = "https://github.com/vitatAkhil/node-schedule.git";
const RUNS = [1, 2, 3].map((run) => ({ run, passed: true, output: "ok" }));

function git(cwd: string, ...args: string[]): string {
	return (spawnSync("git", args, { cwd, encoding: "utf8" }).stdout ?? "").trim();
}

/** A small script that runs a node module, so the code under test can call it like a program. */
function program(base: string, name: string, body: string): string {
	const mjs = join(base, `${name}.mjs`);
	writeFileSync(mjs, body);
	const sh = join(base, `${name}.sh`);
	writeFileSync(sh, `#!/bin/sh\nexec node "${mjs}" "$@"\n`);
	spawnSync("chmod", ["+x", sh]);
	return sh;
}

/** Fake tirion, gh and npm. gh and npm write each call to gh.log and npm.log; npm test exits with npm-exit.txt. */
function fakePrograms(base: string): void {
	const ghLog = JSON.stringify(join(base, "gh.log"));
	const headFile = JSON.stringify(join(base, "head.txt"));
	const npmLog = JSON.stringify(join(base, "npm.log"));
	const npmExit = JSON.stringify(join(base, "npm-exit.txt"));
	process.env.TIRION_BIN = program(base, "fake-tirion", `
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
const argv = process.argv.slice(2);
const at = (flag) => argv[argv.indexOf(flag) + 1];
if (argv.includes("--cd")) writeFileSync(join(at("--cd"), "lib/gate-fix.txt"), "gate fix\\n");
if (argv.includes("--result-file")) {
  mkdirSync(dirname(at("--result-file")), { recursive: true });
  writeFileSync(at("--result-file"), JSON.stringify({ session_id: "fake", exit_code: 0, final_text: "JOB DONE", tools: { calls: [] } }));
}
`);
	process.env.GH_BIN = program(base, "fake-gh", `
import { appendFileSync, readFileSync } from "node:fs";
const argv = process.argv.slice(2);
appendFileSync(${ghLog}, JSON.stringify(argv) + "\\n");
if (argv.includes("headRefOid")) console.log(readFileSync(${headFile}, "utf8").trim());
else if (argv.includes("--json")) console.log(JSON.stringify({ number: 42, url: "https://github.com/vitatAkhil/node-schedule/pull/42" }));
`);
	process.env.NPM_BIN = program(base, "fake-npm", `
import { appendFileSync, readFileSync } from "node:fs";
if (process.argv[2] === "test") {
  appendFileSync(${npmLog}, "test\\n");
  let code = 0;
  try { code = Number(readFileSync(${npmExit}, "utf8")); } catch { code = 0; }
  process.exit(code);
}
`);
}

interface PushedJob { base: string; nightDir: string; target: string; origin: string; id: string; shaA: string }

/**
 * A job that pushed commit A as PR #42 and saved 3 passing test runs for it: the state that a kill in the
 * gate step leaves (lastStep "push", so the Checker starts again at the gate).
 */
function pushedJob(id: string): PushedJob {
	const base = join(tmpdir(), `nightcrew-gate-${id}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
	const target = join(base, "target");
	const origin = join(base, "origin.git");
	const nightDir = join(base, "night");
	mkdirSync(target, { recursive: true });
	mkdirSync(origin, { recursive: true });
	mkdirSync(join(nightDir, "jobs"), { recursive: true });
	git(origin, "init", "--bare");
	git(target, "init");
	git(target, "config", "user.email", "test@nightcrew");
	git(target, "config", "user.name", "Test");
	mkdirSync(join(target, "lib"));
	mkdirSync(join(target, "test"));
	writeFileSync(join(target, ".gitignore"), "node_modules\n");
	writeFileSync(join(target, "lib/utils.js"), "export const ok = true;\n");
	writeFileSync(join(target, "test/basic.test.js"), 'import { test } from "node:test";\ntest("passing", () => {});\n');
	writeFileSync(join(target, "package.json"), JSON.stringify({ name: "target", version: "1.0.0", type: "module", scripts: { test: "node --test" } }));
	git(target, "add", "-A");
	git(target, "commit", "-m", "initial");
	git(target, "remote", "add", "origin", FORK);
	git(target, "config", `url.${origin}.insteadOf`, FORK);
	git(target, "push", "-u", "origin", "master");
	git(target, "checkout", "-B", `nighttrace/${id}`);
	writeFileSync(join(target, "lib/utils.js"), "export const ok = Boolean(1);\n");
	git(target, "commit", "-am", "fix");
	git(target, "push", "-u", "origin", `nighttrace/${id}`);
	const shaA = git(target, "rev-parse", "HEAD");

	const card = { id, kind: "issue-fix", title: `Fix ${id}`, files: ["lib/utils.js"] };
	writeFileSync(join(nightDir, "jobs", `${id}.json`), JSON.stringify(card));
	const job = {
		...card, riskScore: 30, status: "in-progress", lastStep: "push", attempts: 1,
		prNumber: 42, prUrl: "https://github.com/vitatAkhil/node-schedule/pull/42", testResultsData: RUNS, testedSha: shaA,
	};
	writeFileSync(join(nightDir, "state.json"), JSON.stringify({ step: "jobs", target, jobs: { [id]: job } }));
	fakePrograms(base);
	return { base, nightDir, target, origin, id, shaA };
}

/**
 * A fake SonarCloud for PR #42. It analyses the fork branch's latest commit, but shows `lagging` for the first
 * `lag` reads of the PR list. Its gate fails on commit `failing` and passes on any other.
 */
function fakeSonar(j: PushedJob, failing: string, lag = 0, lagging = j.shaA) {
	let reads = 0;
	const analysed = () => (reads <= lag ? lagging : git(j.origin, "rev-parse", `nighttrace/${j.id}`));
	const reply = (body: unknown) => ({ ok: true, json: async () => body });
	return async (url: string | URL) => {
		const u = String(url);
		if (u.includes("/api/project_pull_requests/list")) {
			reads++;
			return reply({ pullRequests: [{ key: "42", commit: { sha: analysed() } }] });
		}
		if (u.includes("/api/issues/")) return reply({ issues: [{ message: "Fix this", rule: "javascript:S1" }] });
		const failed = analysed() === failing;
		return reply({ projectStatus: failed ? { status: "ERROR", failedCriteria: [{ parameter: "new_violations", op: "GT", threshold: "0" }] } : { status: "OK" } });
	};
}

async function runGate(j: PushedJob, sonar: ReturnType<typeof fakeSonar>) {
	await createJobsTool(j.nightDir, { fetch: sonar as unknown as typeof fetch }).execute({});
	return JSON.parse(readFileSync(join(j.nightDir, "jobs", `${j.id}.job.json`), "utf8"));
}

function lines(file: string): string[] {
	try {
		return readFileSync(file, "utf8").split("\n").filter(Boolean);
	} catch {
		return [];
	}
}

const npmTests = (j: PushedJob) => lines(join(j.base, "npm.log")).length;
const merges = (j: PushedJob) => lines(join(j.base, "gh.log")).map((l) => JSON.parse(l) as string[]).filter((a) => a[1] === "merge");
const forkHead = (j: PushedJob) => git(j.origin, "rev-parse", `nighttrace/${j.id}`);

/** The job merged commit `sha` with 3 test runs of its own, and only that commit. */
function assertMergedWithOwnRuns(j: PushedJob, record: { status: string; evidence?: { sha: string; tests: unknown } }, sha: string) {
	assert.equal(record.status, "merged");
	assert.equal(record.evidence?.sha, sha);
	assert.deepEqual(record.evidence?.tests, { runs: 3, passed: 3 });
	assert.equal(npmTests(j), 3, "the 3 test runs are new, not the ones saved for commit A");
	assert.equal(merges(j).length, 1);
	assert.equal(merges(j)[0][merges(j)[0].indexOf("--match-head-commit") + 1], sha);
}

/** Another stand-in for Tirion, for one test: it runs `change` in the target and answers JOB DONE. */
function tirionThat(j: PushedJob, change: string): void {
	process.env.TIRION_BIN = program(j.base, "other-tirion", [
		'import { rmSync, writeFileSync } from "node:fs";',
		"const argv = process.argv.slice(2);",
		"const at = (flag) => argv[argv.indexOf(flag) + 1];",
		change,
		'if (argv.includes("--result-file")) writeFileSync(at("--result-file"), JSON.stringify({ session_id: "fake", exit_code: 0, final_text: "JOB DONE", tools: { calls: [] } }));',
	].join(String.fromCharCode(10)));
}

test("kill during the gate fix: the half-done changes go to git's stash and the gate fix starts again", async () => {
	const j = pushedJob("kill-in-fix");
	writeFileSync(join(j.target, "lib/utils.js"), "export const ok = 'half';\n");
	writeFileSync(join(j.target, "lib/half-done.txt"), "half\n");
	const record = await runGate(j, fakeSonar(j, j.shaA));
	const head = forkHead(j);
	assert.notEqual(head, j.shaA);
	assertMergedWithOwnRuns(j, record, head);
	assert.match(git(j.target, "stash", "list"), /changes no test run covers/);
	assert.equal(spawnSync("git", ["cat-file", "-e", `${head}:lib/half-done.txt`], { cwd: j.target }).status, 128, "untested changes are not shipped");
});

test("kill after the gate fix's tests, before its commit: the tested changes are put aside and tested again", async () => {
	const j = pushedJob("kill-before-commit");
	writeFileSync(join(j.target, "lib/gate-fix.txt"), "gate fix\n");
	const record = await runGate(j, fakeSonar(j, j.shaA));
	assertMergedWithOwnRuns(j, record, forkHead(j));
	assert.match(git(j.target, "stash", "list"), /changes no test run covers/);
});

test("kill after the gate fix's commit, before its push: the tests and the guard run again, then the commit is pushed", async () => {
	const j = pushedJob("kill-before-push");
	writeFileSync(join(j.target, "lib/gate-fix.txt"), "gate fix\n");
	git(j.target, "add", "-A");
	git(j.target, "commit", "-m", "gate fix");
	const shaB = git(j.target, "rev-parse", "HEAD");
	assert.equal(forkHead(j), j.shaA);
	const record = await runGate(j, fakeSonar(j, j.shaA));
	assert.equal(forkHead(j), shaB);
	assertMergedWithOwnRuns(j, record, shaB);
});

test("kill after the gate fix's push, before SonarQube's new analysis: the new commit gets its own test runs", async () => {
	const j = pushedJob("kill-before-analysis");
	writeFileSync(join(j.target, "lib/gate-fix.txt"), "gate fix\n");
	git(j.target, "add", "-A");
	git(j.target, "commit", "-m", "gate fix");
	git(j.target, "push", "origin", `nighttrace/${j.id}`);
	const shaB = git(j.target, "rev-parse", "HEAD");
	const record = await runGate(j, fakeSonar(j, j.shaA, 2));
	assertMergedWithOwnRuns(j, record, shaB);
});

test("old test runs never vouch for a newer commit: when its own tests fail, there is no evidence and no merge", async () => {
	const j = pushedJob("stale-runs");
	writeFileSync(join(j.target, "lib/gate-fix.txt"), "gate fix\n");
	git(j.target, "add", "-A");
	git(j.target, "commit", "-m", "gate fix");
	git(j.target, "push", "origin", `nighttrace/${j.id}`);
	writeFileSync(join(j.base, "npm-exit.txt"), "1");
	const record = await runGate(j, fakeSonar(j, "none"));
	assert.equal(record.status, "gave-up");
	assert.equal(record.evidence, undefined);
	assert.equal(npmTests(j), 1);
	assert.equal(merges(j).length, 0);
});

test("no restart: the saved runs are for the pushed commit, so the tests do not run again", async () => {
	const j = pushedJob("no-restart");
	const record = await runGate(j, fakeSonar(j, "none"));
	assert.equal(record.status, "merged");
	assert.equal(record.evidence?.sha, j.shaA);
	assert.deepEqual(record.evidence?.tests, { runs: 3, passed: 3 });
	assert.equal(npmTests(j), 0);
});

/** A waiting PR's job record for the re-check, the PR's latest commit and SonarCloud's analysis of it. */
function waitingPr(id: string, record: Record<string, unknown>, head: string) {
	const base = join(tmpdir(), `nightcrew-recheck-${id}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
	const nightDir = join(base, "night");
	mkdirSync(join(nightDir, "jobs"), { recursive: true });
	writeFileSync(join(nightDir, "jobs", `${id}.job.json`), JSON.stringify({ id, status: "waits-for-gate", prNumber: 42, riskScore: 30, testResultsData: RUNS, ...record }));
	fakePrograms(base);
	writeFileSync(join(base, "head.txt"), head);
	const sonar = async (url: string | URL) => ({
		ok: true,
		json: async () => (String(url).includes("project_pull_requests") ? { pullRequests: [{ key: "42", commit: { sha: head } }] } : { projectStatus: { status: "OK" } }),
	});
	return {
		read: () => JSON.parse(readFileSync(join(nightDir, "jobs", `${id}.job.json`), "utf8")),
		recheck: () => reCheckGates(nightDir, 2, sonar as unknown as typeof fetch),
		merges: () => lines(join(base, "gh.log")).filter((l) => l.includes('"merge"')),
	};
}

const SHA_X = "a".repeat(40);
const SHA_Y = "b".repeat(40);

test("re-check of a waiting PR: evidence and a merge when the test runs are for its latest commit", async () => {
	const pr = waitingPr("recheck-same", { testedSha: SHA_X }, SHA_X);
	await pr.recheck();
	const record = pr.read();
	assert.equal(record.status, "merged");
	assert.equal(record.evidence.sha, SHA_X);
	assert.ok(verifiedByEvidence(record.evidence));
	assert.equal(pr.merges().length, 1);
});

test("re-check of a waiting PR: no evidence and no merge when the test runs are for another commit", async () => {
	const pr = waitingPr("recheck-other", { testedSha: SHA_Y }, SHA_X);
	await pr.recheck();
	const record = pr.read();
	assert.equal(record.status, "ready-for-review");
	assert.equal(record.evidence, undefined);
	assert.equal(pr.merges().length, 0);
});

test("re-check of a waiting PR: a PR the Checker held is not merged", async () => {
	const pr = waitingPr("recheck-held", { testedSha: SHA_X, holdReason: "it changes test files" }, SHA_X);
	await pr.recheck();
	const record = pr.read();
	assert.equal(record.status, "ready-for-review");
	assert.equal(record.evidence.sha, SHA_X);
	assert.equal(pr.merges().length, 0);
});

test("a gate fix that changes nothing: the job gives up, and nothing is merged", async () => {
	const j = pushedJob("fix-nothing");
	tirionThat(j, "");
	const record = await runGate(j, fakeSonar(j, j.shaA));
	assert.equal(record.status, "gave-up");
	assert.match(String(record.gaveUpReason), /the gate fix changed nothing/);
	assert.equal(merges(j).length, 0);
});

test("testedMismatch: test runs count only for the commit they ran on", () => {
	assert.equal(testedMismatch(SHA_X, SHA_X), undefined);
	assert.equal(testedMismatch(SHA_X, undefined), "NightTrace kept no test runs for this PR");
	assert.equal(testedMismatch(SHA_X, SHA_Y), "the test runs are for commit bbbbbbb, but the PR's latest commit is aaaaaaa");
});

test("a gate fix that deletes a test: the guard sees the gate fix itself, and it is not pushed", async () => {
	const j = pushedJob("fix-deletes-test");
	tirionThat(j, 'if (argv.includes("--cd")) rmSync(at("--cd") + "/test/basic.test.js");');
	const record = await runGate(j, fakeSonar(j, j.shaA));
	assert.equal(record.status, "gave-up");
	assert.match(String(record.gaveUpReason), /guard: .*test file deleted/);
	assert.equal(forkHead(j), j.shaA);
	assert.equal(merges(j).length, 0);
});

test("a gate fix that cannot be pushed: the job gives up at once, with no evidence and no merge", async () => {
	const j = pushedJob("push-refused");
	const hook = join(j.origin, "hooks", "pre-receive");
	writeFileSync(hook, `#!/bin/sh
echo "push refused by the test" >&2
exit 1
`);
	spawnSync("chmod", ["+x", hook]);
	const record = await runGate(j, fakeSonar(j, j.shaA));
	assert.equal(record.status, "gave-up");
	assert.match(String(record.gaveUpReason), /gate fix not pushed/);
	assert.equal(record.evidence, undefined);
	assert.equal(record.testedSha, j.shaA, "the new test runs are not kept for a commit the fork does not have");
	assert.equal(forkHead(j), j.shaA);
	assert.equal(merges(j).length, 0);
});
