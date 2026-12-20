/**
 * Night 2 extras:
 *   - the ws fork is an allowed target; weak-hash findings are review-only (the WebSocket handshake must use SHA-1)
 *   - the morning report shows what the Reviewer's safety checks stopped
 *   - the morning report can be opened as a GitHub issue on the fork, once per night
 *   - the pull-the-plug script is valid shell
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { isForkRemote } from "../dist/tools.js";
import { REVIEW_ONLY_RULES } from "../dist/agents/lead.js";
import { MAX_ISSUE_BODY, issueBody, issueTitle, postMorningIssue, safetyLines } from "../dist/morning.js";

// Keep these tests away from the real runs/ folder and the real gh
const runsDir = join(tmpdir(), `nighttrace-ideas-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
mkdirSync(runsDir, { recursive: true });
process.env.NIGHTTRACE_RUNS_DIR = runsDir;
const ghCalls = join(runsDir, "gh-calls.txt");
const fakeGh = join(runsDir, "fake-gh");
writeFileSync(fakeGh, `#!/bin/sh\necho "$@" >> '${ghCalls}'\necho https://github.com/vitatAkhil/ws/issues/1\n`);
chmodSync(fakeGh, 0o755);
process.env.GH_BIN = fakeGh;

function ghCallCount(): number {
    return existsSync(ghCalls) ? readFileSync(ghCalls, "utf8").trim().split("\n").filter(Boolean).length : 0;
}

function tmpNight(name: string): string {
    const night = join(runsDir, name, "night2");
    mkdirSync(night, { recursive: true });
    return night;
}

const report = ["# Morning Report", "", "While you slept: 2 merged, 1 wait for you, 0 gave up", "", "## Merged", "", "- PR #3", ""].join("\n");

test("the ws fork is an allowed target, the upstream repository is not", () => {
    assert.ok(isForkRemote("https://github.com/vitatAkhil/ws.git"));
    assert.ok(!isForkRemote("https://github.com/websockets/ws.git"));
});

test("weak-hash findings are review-only: the WebSocket handshake must use SHA-1", () => {
    assert.ok(REVIEW_ONLY_RULES.has("javascript:S4790"));
});

test("safetyLines counts the PRs the safety checks closed", () => {
    const decisions = new Map([
        [1, { action: "close", reason: "the change only adds comments or changes nothing, so it does not fix the issue" }],
        [2, { action: "close", reason: "it moves accepts down from 2.0.0 to 1.3.9" }],
        [3, { action: "close", reason: "the change only adds comments or changes nothing, so it does not fix the issue" }],
        [4, { action: "merge", reason: "safe" }],
        [5, { action: "close", reason: "it needs Node 18 but the repository supports Node 10" }],
    ]);
    const text = safetyLines(decisions).join("\n");
    assert.match(text, /## Safety checks/);
    assert.match(text, /closed 3 PR\(s\)/);
    assert.match(text, /- 2 only added comments or changed nothing/);
    assert.match(text, /- 1 moved a package to an older version/);
    assert.doesNotMatch(text, /quality gate/);
});

test("safetyLines is empty when no safety check closed a PR", () => {
    assert.deepEqual(safetyLines(new Map([[4, { action: "merge", reason: "safe" }]])), []);
});

test("issueTitle names the night and the day", () => {
    assert.equal(issueTitle("night2", "2026-12-21"), "NightTrace morning report: night2 (2026-12-21)");
});

test("issueBody drops the first heading and adds a footer", () => {
    const body = issueBody(report, "night2");
    assert.ok(body.startsWith("While you slept: 2 merged"));
    assert.match(body, /not from a model/);
    assert.match(body, /runs\/night2\/morning-report\.md/);
});

test("issueBody cuts a very long report to fit a GitHub issue", () => {
    const body = issueBody("# Morning Report\n\n" + "x".repeat(100000), "night2");
    assert.ok(body.length <= MAX_ISSUE_BODY);
    assert.match(body, /cut to fit a GitHub issue/);
});

test("postMorningIssue does nothing unless NIGHT_REPORT_ISSUE is on", async () => {
    delete process.env.NIGHT_REPORT_ISSUE;
    process.env.TARGET_REPO = "vitatAkhil/ws";
    const before = ghCallCount();
    const result = await postMorningIssue(tmpNight("off"), report);
    assert.equal(result.posted, false);
    assert.equal(ghCallCount(), before);
});

test("postMorningIssue never posts to a repository that is not an allowed fork", async () => {
    process.env.NIGHT_REPORT_ISSUE = "on";
    process.env.TARGET_REPO = "websockets/ws";
    const before = ghCallCount();
    const result = await postMorningIssue(tmpNight("upstream"), report);
    assert.equal(result.posted, false);
    assert.match(result.reason ?? "", /not an allowed fork/);
    assert.equal(ghCallCount(), before);
});

test("postMorningIssue opens one issue per night, even after a restart", async () => {
    process.env.NIGHT_REPORT_ISSUE = "on";
    process.env.TARGET_REPO = "vitatAkhil/ws";
    const night = tmpNight("once");
    const before = ghCallCount();
    const first = await postMorningIssue(night, report);
    assert.equal(first.posted, true);
    assert.equal(first.url, "https://github.com/vitatAkhil/ws/issues/1");
    assert.equal(ghCallCount(), before + 1);
    const call = readFileSync(ghCalls, "utf8").trim().split("\n").pop() ?? "";
    assert.match(call, /^issue create --repo vitatAkhil\/ws --title NightTrace morning report: night2 /);
    assert.ok(readFileSync(join(night, "morning-issue.md"), "utf8").startsWith("While you slept"));
    const second = await postMorningIssue(night, report);
    assert.equal(second.posted, false);
    assert.equal(second.url, "https://github.com/vitatAkhil/ws/issues/1");
    assert.equal(ghCallCount(), before + 1);
});

test("the pull-the-plug script is valid shell", () => {
    const result = spawnSync("/bin/bash", ["-n", "scripts/pull-the-plug.sh"]);
    assert.equal(result.status, 0, String(result.stderr));
});