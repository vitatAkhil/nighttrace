import { test } from "node:test";
import assert from "node:assert";
import { changedLineCount, gateFromRollup, ruleDecision, parseReview, buildReviewPrompt } from "../dist/agents/reviewer.js";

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