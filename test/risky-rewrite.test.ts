/**
 * Rewrites that passed every test and the gate in night 7 (CyberChef) and still changed what the program does.
 * They wait for a person now: the Reviewer keeps them, and the Checker does not merge them itself.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { regexesOn, riskyRewriteReason } from "../dist/risky-rewrite.js";
import { ruleDecision } from "../dist/agents/reviewer.js";

const B = String.fromCharCode(92);
const diff = (...body: string[]) => ["diff --git a/src/a.mjs b/src/a.mjs", "--- a/src/a.mjs", "+++ b/src/a.mjs", "@@ -1 +1 @@", ...body, ""].join(String.fromCharCode(10));
const NO_BREAK = `${B} No newline at end of file`;

test("a changed regular expression waits for a person (CyberChef PR #111 and #115)", () => {
	const made = diff(`-const IP = new RegExp("(?:${B}${B}d+)", "g");`, `+const IP = new RegExp("^(?:${B}${B}d+)$", "g");`);
	assert.match(String(riskyRewriteReason(made)), /src.a.mjs: it changes a regular expression/);
	assert.match(String(riskyRewriteReason(diff("-t = s.replace(/(a|b)+/g, x);", "+t = s.replace(/[ab]+/g, x);"))), /regular expression/);
	assert.equal(ruleDecision({ headRefName: "nighttrace/sonar-A1" }, "SUCCESS", made)?.action, "keep");
});

test("a 32-bit cut that becomes a Math call waits for a person (CyberChef PR #105)", () => {
	assert.match(String(riskyRewriteReason(diff("-return (p / size | 0) - 1;", "+return Math.trunc(p / size) - 1;"))), /32-bit cut/);
	assert.equal(riskyRewriteReason(diff("-return Math.min(a || 0, b);", "+return Math.min(a ?? 0, b);")), undefined);
});

test("a fix that also drops the last line break of a file waits for a person (CyberChef PR #102)", () => {
	assert.match(String(riskyRewriteReason(diff("-export default A;", "+export default A;", NO_BREAK))), /drops the line break/);
	assert.equal(riskyRewriteReason(diff("-export default A;", NO_BREAK, "+export default B;", NO_BREAK)), undefined);
});

test("harmless rewrites do not wait", () => {
	assert.equal(riskyRewriteReason(diff("-const n = parseInt(s.replace(/a/g, ''), 10);", "+const n = Number.parseInt(s.replace(/a/g, ''), 10);")), undefined);
	assert.equal(riskyRewriteReason(diff("-const r = a / b / parseFloat(c); // x", "+const r = a / b / Number.parseFloat(c); // x")), undefined);
	assert.equal(riskyRewriteReason(diff("+const added = /new code/;")), undefined);
	assert.equal(riskyRewriteReason(diff("-a = /x/;", "+a = /y/;").replaceAll("a.mjs", "a.json")), undefined);
	assert.deepEqual(regexesOn(`f(/[/]${B}/b/g, x / 2 / y)`), [`/[/]${B}/b/`]);
	assert.deepEqual(regexesOn("a = / not closed"), []);
});