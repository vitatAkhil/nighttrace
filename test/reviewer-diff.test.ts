/**
 * The Reviewer must not judge a pull request by a diff it could not read.
 * `gh pr diff` can fail (a network drop, a rate limit) and then prints nothing. An empty diff looks like
 * "the change only adds comments or changes nothing", and that rule closes the pull request.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { ruleDecision, usableDiff } from "../dist/agents/reviewer.js";

const NL = String.fromCharCode(10);
const DIFF = ["diff --git a/lib/a.js b/lib/a.js", "--- a/lib/a.js", "+++ b/lib/a.js", "@@ -1 +1 @@", "-const a = 1", "+const a = 2", ""].join(NL);

test("a diff that gh printed with exit code 0 is used as it is", () => {
	assert.equal(usableDiff({ code: 0, stdout: DIFF }), DIFF);
});

test("a failed gh call or an empty answer is not a diff", () => {
	assert.equal(usableDiff({ code: 1, stdout: "" }), undefined);
	assert.equal(usableDiff({ code: 1, stdout: DIFF }), undefined);
	assert.equal(usableDiff({ code: 0, stdout: "" }), undefined);
	assert.equal(usableDiff({ code: 0, stdout: " " + NL }), undefined);
});

test("why it matters: the rules would close a pull request with an empty diff", () => {
	const decision = ruleDecision({ headRefName: "nighttrace/pkg-a" }, "SUCCESS", "");
	assert.equal(decision?.action, "close");
});