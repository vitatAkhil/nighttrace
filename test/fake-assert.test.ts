/**
 * Night 2 lesson: fake fixes for "add an assertion" issues (SonarQube S2699).
 * On the ws fork the model added `assert.ok(true); // Added assertion to satisfy SonarQube` (PR #7).
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { fakeFixReason } from "../dist/fake-assert.js";
import { ruleDecision } from "../dist/agents/reviewer.js";
import { REVIEW_ONLY_RULES } from "../dist/agents/lead.js";
import { safetyLines } from "../dist/morning.js";

// The real change from PR #7 on the ws fork
const pr7 = [
    "diff --git a/test/websocket.test.js b/test/websocket.test.js",
    "--- a/test/websocket.test.js",
    "+++ b/test/websocket.test.js",
    "@@ -5423,6 +5423,7 @@ describe('WebSocket', () => {",
    "           assert.strictEqual(reason.buffer.byteLength, reason.length);",
    "+          assert.ok(true); // Added assertion to satisfy SonarQube",
    "           wss.close(done);",
].join("\n");

test("fakeFixReason finds the always-true assertion from ws PR #7", () => {
    const reason = fakeFixReason(pr7) ?? "";
    assert.match(reason, /always true/);
    assert.match(reason, /assert\.ok\(true\)/);
    assert.match(reason, /so it only hides the SonarQube issue$/);
});

test("fakeFixReason finds other assertions that can never fail", () => {
    const lines = [
        "assert(true);",
        "assert.ok(1)",
        "assert.ok(true, 'it works')",
        "assert.strictEqual(a, a);",
        "assert.deepEqual(list.length, list.length)",
        "expect(true).toBe(true);",
        "expect(1).toBeTruthy();",
    ];
    for (const line of lines) {
        assert.match(fakeFixReason(`+    ${line}`) ?? "", /always true/, line);
    }
});

test("fakeFixReason finds an assertion added only to satisfy SonarQube", () => {
    assert.match(fakeFixReason("+    assert.ok(ws); // to satisfy SonarQube") ?? "", /only to satisfy SonarQube/);
});

test("fakeFixReason leaves real assertions and real fixes alone", () => {
    const real = [
        "+++ b/test/websocket.test.js",
        "+    assert.strictEqual(code, 1000);",
        "+    assert.ok(ws);",
        "+    assert.ok(trueCount > 0);",
        "+    assert.strictEqual(a, b);",
        "+    testCount = Number.parseInt(data); // to satisfy SonarQube S7773",
        "-    assert.ok(true);",
    ].join("\n");
    assert.strictEqual(fakeFixReason(real), undefined);
});

test("the Reviewer closes a fake fix even when the tests and the gate passed", () => {
    const decision = ruleDecision({ headRefName: "nighttrace/sonar-x" }, "SUCCESS", pr7);
    assert.strictEqual(decision?.action, "close");
    assert.match(decision?.reason ?? "", /only hides the SonarQube issue/);
});

test("the Reviewer still sends a real test fix to Tirion", () => {
    const realFix = "+++ b/test/a.test.js\n+    assert.strictEqual(code, 1000);";
    assert.strictEqual(ruleDecision({ headRefName: "nighttrace/sonar-y" }, "SUCCESS", realFix), undefined);
});

test("tests with no assertion are review-only: SonarQube does not see assertions inside callbacks", () => {
    assert.ok(REVIEW_ONLY_RULES.has("javascript:S2699"));
    assert.ok(REVIEW_ONLY_RULES.has("javascript:S4790"));
});

test("the morning report counts fake fixes under Safety checks", () => {
    const text = safetyLines(new Map([[7, { action: "close", reason: fakeFixReason(pr7) ?? "" }]])).join("\n");
    assert.match(text, /closed 1 PR\(s\)/);
    assert.match(text, /- 1 added a fake assertion that only hides the SonarQube issue/);
    assert.match(text, /after night 2/);
});