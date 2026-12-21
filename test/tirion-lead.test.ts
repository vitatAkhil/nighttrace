/**
 * Tirion's lead (tirionLeadArgs in src/agents/jobs.ts): the flags every Tirion call of NightTrace gets.
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";

const { maxModelRequests, tirionLeadArgs } = await import("../dist/agents/jobs.js");

test("tirionLeadArgs: a cap on model requests, no helper agents, no memory saving; the cap can be set and a bad value is ignored", () => {
	assert.deepEqual(tirionLeadArgs({}), ["--max-model-requests", "150", "--no-subagents", "--no-memory-auto-save"]);
	assert.deepEqual(tirionLeadArgs({ TIRION_MAX_REQUESTS: "40" }).slice(0, 2), ["--max-model-requests", "40"]);
	for (const bad of ["", "0", "-5", "many"]) assert.equal(maxModelRequests({ TIRION_MAX_REQUESTS: bad }), 150, bad);
	assert.equal(maxModelRequests({ TIRION_MAX_REQUESTS: "12" }), 12);
});