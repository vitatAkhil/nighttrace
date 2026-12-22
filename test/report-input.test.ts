/**
 * The report step takes the night's own input (its rounds and hours), not the result of the step before it.
 * Without this the morning report said "Rounds: 1" and "Hours worked: 0" for every night.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { AgentWorkflowRunner, OmegaRuntime, ProviderRegistry, ToolRegistry, tool } from "@future-agi/omega-core";
import { createReportWorkflow } from "../dist/night.js";

test("the report step gets the rounds and hours of the night", async () => {
	const seen: Record<string, any> = {};
	const tools = new ToolRegistry();
	for (const name of ["receipts", "approvals", "audit-merges", "report"]) {
		tools.register(tool({ name, description: name, inputSchema: {}, execute: async (input: any) => { seen[name] = input; return { status: "ok" }; } }));
	}
	const runner = new AgentWorkflowRunner({ runtime: new OmegaRuntime({ tools, providers: new ProviderRegistry() }) });
	await runner.run(createReportWorkflow(), { input: { roundsCompleted: 7, hoursWorked: "6.5" } });
	assert.equal(seen.report.roundsCompleted, 7);
	assert.equal(seen.report.hoursWorked, "6.5");
	assert.equal(seen.receipts.roundsCompleted, 7, "the first step still gets the input too");
});