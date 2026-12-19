import { test } from "node:test";
import assert from "node:assert";
import { changedLineCount, gateFromRollup, ruleDecision, parseReview, buildReviewPrompt, hasAnswer, packageChanges, MAX_REVIEW_RESUMES } from "../dist/agents/reviewer.js";

const codeDiff = ["--- a/test/a.js", "+++ b/test/a.js", "@@ -1 +1 @@", "-  x = parseInt(s, 10);", "+  x = Number.parseInt(s, 10);"].join("\n");

test("changedLineCount counts + and - lines but not file headers", () => {
    assert.strictEqual(changedLineCount(codeDiff), 2);
});

test("gateFromRollup reads the SonarCloud check", () => {
    assert.strictEqual(gateFromRollup(JSON.stringify({ statusCheckRollup: [{ name: "SonarCloud Code Analysis", conclusion: "SUCCESS" }] })), "SUCCESS");
    assert.strictEqual(gateFromRollup(JSON.stringify({ statusCheckRollup: [{ name: "SonarCloud Code Analysis", conclusion: "FAILURE" }] })), "FAILURE");
    assert.strictEqual(gateFromRollup(JSON.stringify({ statusCheckRollup: [] })), "PENDING");
    assert.strictEqual(gateFromRollup("not json"), "PENDING");
});

test("ruleDecision closes failed and comment-only PRs and sends the rest to Tirion", () => {
    assert.strictEqual(ruleDecision({ headRefName: "nighttrace/sonar-a" }, "FAILURE", codeDiff)?.action, "close");
    assert.strictEqual(ruleDecision({ headRefName: "nighttrace/sonar-a" }, "PENDING", codeDiff)?.action, "wait");
    assert.strictEqual(ruleDecision({ headRefName: "nighttrace/sonar-a" }, "SUCCESS", "+  // only a comment")?.action, "close");
    assert.strictEqual(ruleDecision({ headRefName: "nighttrace/pkg-ejs" }, "SUCCESS", codeDiff), undefined);
    assert.strictEqual(ruleDecision({ headRefName: "nighttrace/sonar-a" }, "SUCCESS", codeDiff), undefined);
});

test("ruleDecision sends big changes to Tirion too", () => {
    const big = Array.from({ length: 20 }, (_, i) => `+const v${i} = ${i};`).join("\n");
    assert.strictEqual(ruleDecision({ headRefName: "nighttrace/sonar-a" }, "SUCCESS", big), undefined);
});

test("parseReview merges only on a MERGE line", () => {
    assert.deepStrictEqual(parseReview("MERGE: same behaviour, fixes the smell"), { merge: true, reason: "same behaviour, fixes the smell" });
    assert.deepStrictEqual(parseReview("Some text\nKEEP: changes behaviour"), { merge: false, reason: "changes behaviour" });
    assert.deepStrictEqual(parseReview("I think it is fine"), { merge: false, reason: "no clear answer from Tirion" });
});

test("buildReviewPrompt asks for one MERGE or KEEP line", () => {
    const p = buildReviewPrompt("Fix parseInt", codeDiff);
    assert.ok(p.includes("MERGE: <short reason> or KEEP: <short reason>"));
    assert.ok(p.includes("Number.parseInt"));
});

test("buildReviewPrompt asks for BEFORE and AFTER lines for changed tests", () => {
    const p = buildReviewPrompt("Fix parseInt", codeDiff);
    assert.ok(p.includes("BEFORE:"));
    assert.ok(p.includes("AFTER:"));
});

test("hasAnswer finds a MERGE or KEEP line", () => {
    assert.strictEqual(hasAnswer("Let me look at the code first:"), false);
    assert.strictEqual(hasAnswer("TEST: a | BEFORE: x | AFTER: y\nKEEP: the test is weaker"), true);
    assert.strictEqual(hasAnswer("  MERGE: same behaviour"), true);
    assert.strictEqual(MAX_REVIEW_RESUMES, 3);
});

test("packageChanges reads new versions from the top package.json only", () => {
    const diff = [
        "--- a/package.json",
        "+++ b/package.json",
        "@@ -1,5 +1,5 @@",
        '-    "version": "5.1.0",',
        '+    "version": "5.2.0",',
        '-    "nyc": "15.1.0",',
        '+    "nyc": "^18.0.0",',
        '+    "node": ">= 18"',
        "--- a/examples/x/package.json",
        "+++ b/examples/x/package.json",
        '+    "ejs": "7.0.0"',
    ].join("\n");
    assert.deepStrictEqual(packageChanges(diff), [{ name: "nyc", version: "18.0.0" }]);
    assert.deepStrictEqual(packageChanges(codeDiff), []);
});