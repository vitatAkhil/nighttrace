import { test } from "node:test";
import assert from "node:assert";
import { pastLastJob, onlyCommentsChanged, minNodeMajor, nodeTooNew } from "../dist/agents/jobs.js";
import { REVIEW_ONLY_RULES } from "../dist/agents/lead.js";

test("pastLastJob is false when no last-job time is set", () => {
    delete process.env.NIGHTTRACE_LAST_JOB_AT;
    assert.strictEqual(pastLastJob(), false);
});

test("pastLastJob is true only after the last-job time", () => {
    process.env.NIGHTTRACE_LAST_JOB_AT = "1000";
    assert.strictEqual(pastLastJob(500), false);
    assert.strictEqual(pastLastJob(1000), true);
    assert.strictEqual(pastLastJob(2000), true);
    delete process.env.NIGHTTRACE_LAST_JOB_AT;
});

test("onlyCommentsChanged is true for an empty diff and for comment-only diffs", () => {
    assert.strictEqual(onlyCommentsChanged(""), true);
    const diff = ["--- a/test/x.js", "+++ b/test/x.js", "@@ -5,0 +6 @@", "+    // test address for proxy checks", "+", "-  "].join("\n");
    assert.strictEqual(onlyCommentsChanged(diff), true);
});

test("onlyCommentsChanged is false when code changes", () => {
    const diff = ["--- a/lib/x.js", "+++ b/lib/x.js", "@@ -1 +1 @@", "-if (!isNaN(a)) {", "+if (!Number.isNaN(a)) {"].join("\n");
    assert.strictEqual(onlyCommentsChanged(diff), false);
});

test("minNodeMajor reads the lowest Node major of a range", () => {
    assert.strictEqual(minNodeMajor(">= 18"), 18);
    assert.strictEqual(minNodeMajor("20||>=22"), 20);
    assert.strictEqual(minNodeMajor(">=22"), 22);
    assert.strictEqual(minNodeMajor(undefined), undefined);
});

test("nodeTooNew refuses a package that needs a newer Node than the project", () => {
    assert.strictEqual(nodeTooNew(">= 18", ">=22"), "needs Node 22+, but the project supports Node 18");
    assert.strictEqual(nodeTooNew(">= 18", "20||>=22"), "needs Node 20+, but the project supports Node 18");
    assert.strictEqual(nodeTooNew(">= 18", ">=0.12.18"), undefined);
    assert.strictEqual(nodeTooNew(undefined, ">=22"), undefined);
});

test("hardcoded-IP and http rules are review-only", () => {
    assert.ok(REVIEW_ONLY_RULES.has("javascript:S1313"));
    assert.ok(REVIEW_ONLY_RULES.has("javascript:S5332"));
    assert.ok(!REVIEW_ONLY_RULES.has("javascript:S7773"));
});