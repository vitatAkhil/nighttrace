/**
 * SonarQube asks for Number.isNaN over isNaN: that fix can change results, so a person decides it.
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { changesMeaning } from "../dist/agents/lead.js";

test("changesMeaning: isNaN and isFinite fixes go to a person, because isNaN and isFinite turn the value into a number first", () => {
    assert.ok(changesMeaning({ rule: "javascript:S7773", message: "Prefer `Number.isNaN` over `isNaN`." }));
    assert.ok(changesMeaning({ rule: "typescript:S7773", message: "Prefer `Number.isFinite` over `isFinite`." }));
});

test("changesMeaning: Number.NaN, Number.parseInt and Number.parseFloat fixes stay with NightTrace, they are the same values", () => {
    assert.equal(changesMeaning({ rule: "javascript:S7773", message: "Prefer `Number.NaN` over `NaN`." }), false);
    assert.equal(changesMeaning({ rule: "javascript:S7773", message: "Prefer `Number.parseInt` over `parseInt`." }), false);
    assert.equal(changesMeaning({ rule: "javascript:S7773", message: "Prefer `Number.parseFloat` over `parseFloat`." }), false);
    assert.equal(changesMeaning({ rule: "javascript:S1244", message: "Prefer `Number.isNaN` over `isNaN`." }), false);
    assert.equal(changesMeaning({}), false);
});