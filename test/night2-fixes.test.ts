/**
 * Fixes after Night 1:
 *   - package "updates" that are really downgrades are skipped (Lead) and closed (Reviewer)
 *   - the Reviewer closes comment-only changes and downgrades without waiting for the SonarQube gate
 *   - a comment added to the end of a code line is not a code change
 *   - one job per SonarQube rule per file
 *   - the morning report counts the Reviewer's merges and groups the same "needs a person" line
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { chmodSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { compareVersions } from "../dist/version.js";
import { onlyCommentsChanged, stripLineComment } from "../dist/agents/jobs.js";
import { packageChanges, packageDowngrade, parseReview, ruleDecision } from "../dist/agents/reviewer.js";
import { reviewerDecisions } from "../dist/agents/report.js";

// Keep these tests away from the real runs/ folder and the real gh
const runsDir = join(tmpdir(), `nighttrace-night2-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
mkdirSync(runsDir, { recursive: true });
process.env.NIGHTTRACE_RUNS_DIR = runsDir;
const fakeGh = join(runsDir, "fake-gh");
writeFileSync(fakeGh, "#!/bin/sh\necho '[]'\n");
chmodSync(fakeGh, 0o755);
process.env.GH_BIN = fakeGh;

function tmpNight(name: string): { base: string; night: string } {
    const base = join(runsDir, name);
    const night = join(base, "test-night");
    mkdirSync(join(night, "jobs"), { recursive: true });
    return { base, night };
}

const pkgDiff = (from: string, to: string) =>
    ["--- a/package.json", "+++ b/package.json", "@@ -1 +1 @@", `-    "accepts": "${from}",`, `+    "accepts": "${to}",`].join("\n");

test("compareVersions compares major, minor and patch", () => {
    assert.ok(compareVersions("1.3.9", "2.0.0") < 0);
    assert.ok(compareVersions("2.0.0", "1.3.9") > 0);
    assert.strictEqual(compareVersions("^2.0.0", "2.0.0"), 0);
    assert.ok(compareVersions("1.10.0", "1.9.9") > 0);
    assert.ok(compareVersions("7.3.2", "6.3.4") > 0);
});

test("stripLineComment drops a // comment at the end but keeps // inside quotes", () => {
    assert.strictEqual(stripLineComment("app.set('trust proxy', '10.0.0.1'); // test proxy"), "app.set('trust proxy', '10.0.0.1');");
    assert.strictEqual(stripLineComment("res.redirect('http://example.com');"), "res.redirect('http://example.com');");
    assert.strictEqual(stripLineComment("// only a comment"), "");
});

test("onlyCommentsChanged is true when a comment is added to the end of a code line", () => {
    const diff = ["--- a/test/x.js", "+++ b/test/x.js", "@@ -1 +1 @@", "-    app.set('trust proxy', '10.0.0.1');", "+    app.set('trust proxy', '10.0.0.1'); // NOSONAR test address"].join("\n");
    assert.strictEqual(onlyCommentsChanged(diff), true);
});

test("onlyCommentsChanged is false when code after // inside a string changes", () => {
    const diff = ["--- a/test/x.js", "+++ b/test/x.js", "@@ -1 +1 @@", "-  res.redirect('http://a.example');", "+  res.redirect('http://b.example');"].join("\n");
    assert.strictEqual(onlyCommentsChanged(diff), false);
});

test("onlyCommentsChanged is false when a code line moves", () => {
    const diff = ["--- a/lib/x.js", "+++ b/lib/x.js", "@@ -1,3 +1,3 @@", "-a();", " b();", "+a();"].join("\n");
    assert.strictEqual(onlyCommentsChanged(diff), false);
});

test("packageDowngrade finds a package that moves to a lower version", () => {
    assert.strictEqual(packageDowngrade(pkgDiff("^2.0.0", "^1.3.9")), "it moves accepts down from 2.0.0 to 1.3.9");
    assert.strictEqual(packageDowngrade(pkgDiff("^1.3.9", "^2.0.0")), undefined);
    assert.deepStrictEqual(packageChanges(pkgDiff("^1.3.9", "^2.0.0")), [{ name: "accepts", version: "2.0.0" }]);
});

test("ruleDecision closes downgrades and comment-only PRs without waiting for the gate", () => {
    assert.deepStrictEqual(ruleDecision({ headRefName: "nighttrace/pkg-accepts" }, "PENDING", pkgDiff("^2.0.0", "^1.3.9")), { action: "close", reason: "it moves accepts down from 2.0.0 to 1.3.9" });
    assert.strictEqual(ruleDecision({ headRefName: "nighttrace/sonar-a" }, "PENDING", "+  // only a comment")?.action, "close");
    assert.strictEqual(ruleDecision({ headRefName: "nighttrace/pkg-accepts" }, "PENDING", pkgDiff("^1.3.9", "^2.0.0"))?.action, "wait");
    assert.strictEqual(ruleDecision({ headRefName: "nighttrace/pkg-accepts" }, "SUCCESS", pkgDiff("^1.3.9", "^2.0.0")), undefined);
});

test("parseReview says when Tirion answered MERGE without a reason", () => {
    assert.deepStrictEqual(parseReview('{"decision": "MERGE", "findings": []}'), { merge: true, reason: "no reason given" });
    assert.deepStrictEqual(parseReview("MERGE"), { merge: false, reason: "Tirion gave no JSON answer" });
    assert.deepStrictEqual(parseReview("no answer"), { merge: false, reason: "Tirion gave no JSON answer" });
});

test("Lead skips downgrades and makes one job per SonarQube rule per file", async () => {
    const { base, night } = tmpNight("lead");
    try {
        writeFileSync(join(night, "scout.json"), JSON.stringify({
            flakyTests: [],
            outdatedPackages: [
                { name: "accepts", current: "2.0.0", wanted: "2.0.0", latest: "1.3.9", location: ".", risk: "high" },
                { name: "ejs", current: "3.1.10", wanted: "3.1.10", latest: "3.2.0", location: ".", risk: "low" },
            ],
            sonarQubeIssues: [
                { key: "S1", type: "BUG", severity: "CRITICAL", rule: "javascript:S2871", message: "sort", file: "test/app.router.js", line: 10 },
                { key: "S2", type: "BUG", severity: "CRITICAL", rule: "javascript:S2871", message: "sort", file: "test/app.router.js", line: 20 },
                { key: "S3", type: "BUG", severity: "CRITICAL", rule: "javascript:S2871", message: "sort", file: "test/app.param.js", line: 5 },
            ],
        }));
        const { createLeadTool } = await import("../dist/agents/lead.js");
        await createLeadTool(night).execute({});
        const ids = readdirSync(join(night, "jobs"))
            .filter((f) => f.endsWith(".json"))
            .map((f) => JSON.parse(readFileSync(join(night, "jobs", f), "utf8")).id)
            .sort();
        assert.deepStrictEqual(ids, ["pkg-ejs", "sonar-S1", "sonar-S3"]);
    } finally {
        rmSync(base, { recursive: true, force: true });
    }
});

const nightLog = [
    "2026-12-19T23:00:00+05:30, NightTrace, Night started: 2026-12-19T23:00:00+05:30 (stop 07:00)",
    "2026-12-19T23:30:00+05:30, Reviewer, PR #5 (nighttrace/sonar-old): merge - from the night before",
    "2026-12-20T00:47:00+05:30, NightTrace, Night started: 2026-12-20T00:47:00+05:30 (stop 07:00)",
    "2026-12-20T01:00:00+05:30, Reviewer, PR #21 (nighttrace/sonar-a): merge - same behaviour",
    "2026-12-20T01:10:00+05:30, Reviewer, PR #13 (nighttrace/sonar-b): merge - an older PR, safe",
    "2026-12-20T01:20:00+05:30, Reviewer, PR #23 (nighttrace/pkg-accepts): close - it moves accepts down from 2.0.0 to 1.3.9",
    "2026-12-20T01:30:00+05:30, Reviewer, PR #1 (nighttrace/pkg-nyc): wait - the SonarQube quality gate has not passed yet",
    "2026-12-20T02:00:00+05:30, Reviewer, PR #1 (nighttrace/pkg-nyc): close - nyc@18.0.0 needs Node 20+, but the project supports Node 18",
    "2026-12-20T02:00:01+05:30, Reviewer, open PRs: 4; merged 2, closed 2, left for a person 0",
];

test("reviewerDecisions keeps the last decision on each PR of this night", () => {
    const decisions = reviewerDecisions(nightLog);
    assert.deepStrictEqual([...decisions.keys()].sort((a, b) => a - b), [1, 13, 21, 23]);
    assert.deepStrictEqual(decisions.get(1), { action: "close", reason: "nyc@18.0.0 needs Node 20+, but the project supports Node 18" });
    assert.deepStrictEqual(decisions.get(13), { action: "merge", reason: "an older PR, safe" });
});

test("morning report counts the Reviewer's merges and groups the same needs-a-person line", async () => {
    const { base, night } = tmpNight("report");
    try {
        writeFileSync(join(night, "jobs", "sonar-a.json"), JSON.stringify({ id: "sonar-a", kind: "issue-fix", title: "Fix a", status: "merged", prNumber: 21 }));
        writeFileSync(join(base, "night-shift.log"), nightLog.join("\n") + "\n");
        writeFileSync(join(night, "needs-person.json"), JSON.stringify([
            { key: "A", file: "test/res.location.js", message: "Using http protocol is insecure." },
            { key: "B", file: "test/res.location.js", message: "Using http protocol is insecure." },
            { key: "C", file: "examples/x.js", message: "Other issue." },
        ]));
        const { createReportTool } = await import("../dist/agents/report.js");
        await createReportTool(night).execute({ target: ".", roundsCompleted: 1, hoursWorked: "6.2" });
        const md = readFileSync(join(night, "morning-report.md"), "utf8");
        const html = readFileSync(join(night, "morning-report.html"), "utf8");
        assert.ok(md.includes("While you slept: 2 merged"), md);
        assert.ok(html.includes("<strong>2 merged</strong>"));
        assert.ok(md.includes("## Reviewer"));
        assert.ok(md.includes("): closed — it moves accepts down from 2.0.0 to 1.3.9"));
        assert.ok(md.includes("): closed — nyc@18.0.0 needs Node 20+"));
        assert.ok(!md.includes("PR #5]"));
        assert.ok(md.includes("- test/res.location.js: Using http protocol is insecure. (2 places)"));
        assert.ok(md.includes("- examples/x.js: Other issue.\n"));
    } finally {
        rmSync(base, { recursive: true, force: true });
    }
});