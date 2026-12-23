/**
 * The morning report said "gate: ok" for every merged job. Nothing ever set the field it printed, so "ok" was
 * a default text and not something read from SonarQube. The words now come from the evidence the Checker saved.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { gateWords } from "../dist/agents/report.js";

test("a job with saved evidence gets the gate's answer and the commit it was for", () => {
	assert.equal(gateWords({ evidence: { sha: "1a2b3c4d5e6f7a8b9c0d1a2b3c4d5e6f7a8b9c0d", sonar: "PASS" } }), "passed on commit 1a2b3c4");
	assert.equal(gateWords({ evidence: { sha: "1a2b3c4d5e6f7a8b9c0d1a2b3c4d5e6f7a8b9c0d", sonar: "FAIL" } }), "failed");
	assert.equal(gateWords({ evidence: { sonar: "PASS" } }), "passed");
});

test("a job with no evidence says so and is never called ok", () => {
	assert.equal(gateWords({}), "not recorded");
	assert.equal(gateWords({ evidence: { sha: "1a2b3c4", sonar: "NOT_RUN" } }), "not recorded");
});