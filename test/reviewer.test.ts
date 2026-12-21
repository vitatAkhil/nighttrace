import { test } from "node:test";
import assert from "node:assert";
import { changedLineCount, gateFromRollup, ruleDecision, parseReview, buildReviewPrompt, hasAnswer, packageChanges, MAX_REVIEW_RESUMES, REVIEW_TOOLS, reviewTirionArgs } from "../dist/agents/reviewer.js";
import { REVIEW_JSON_RULE } from "../dist/review-answer.js";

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

test("parseReview merges only on a JSON MERGE answer; a plain MERGE line no longer merges", () => {
    assert.deepStrictEqual(parseReview('{"decision": "MERGE", "reason": "same behaviour, fixes the smell", "findings": []}'), { merge: true, reason: "same behaviour, fixes the smell" });
    assert.deepStrictEqual(parseReview("MERGE: same behaviour, fixes the smell"), { merge: false, reason: "Tirion gave no JSON answer" });
    assert.deepStrictEqual(parseReview("Some text\nKEEP: changes behaviour"), { merge: false, reason: "Tirion gave no JSON answer" });
    assert.deepStrictEqual(parseReview("I think it is fine"), { merge: false, reason: "Tirion gave no JSON answer" });
});

test("buildReviewPrompt asks for one JSON answer", () => {
    const p = buildReviewPrompt("Fix parseInt", codeDiff);
    assert.ok(p.includes(REVIEW_JSON_RULE));
    assert.ok(p.includes("Number.parseInt"));
});

test("buildReviewPrompt asks for BEFORE and AFTER lines for changed tests", () => {
    const p = buildReviewPrompt("Fix parseInt", codeDiff);
    assert.ok(p.includes("BEFORE:"));
    assert.ok(p.includes("AFTER:"));
});

test("hasAnswer finds a JSON answer, not a plain MERGE or KEEP line", () => {
    assert.strictEqual(hasAnswer("Let me look at the code first:"), false);
    assert.strictEqual(hasAnswer("TEST: a | BEFORE: x | AFTER: y\nKEEP: the test is weaker"), false);
    assert.strictEqual(hasAnswer("  MERGE: same behaviour"), false);
    assert.strictEqual(hasAnswer('TEST: a | BEFORE: x | AFTER: y {"decision": "KEEP", "reason": "the test is weaker", "findings": []}'), true);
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

test("the Reviewer's Tirion only reads: Ask mode and read-only tools, no shell or edit tool", () => {
    const args = reviewTirionArgs("/tmp/pr-7-tree", {});
    const at = args.indexOf("--mode");
    assert.equal(args[at + 1], "ask");
    const allowed = args.flatMap((a, i) => (a === "--allow-tool" ? [args[i + 1]] : []));
    assert.deepStrictEqual(allowed, REVIEW_TOOLS);
    for (const tool of ["shell", "apply_patch", "write_file", "webfetch", "delegate"]) assert.ok(!allowed.includes(tool), `${tool} must stay off`);
    assert.deepStrictEqual(args.slice(0, 2), ["--cd", "/tmp/pr-7-tree"]);
    assert.deepStrictEqual(args.slice(-4), ["--max-model-requests", "150", "--no-subagents", "--no-memory-auto-save"]);
});
