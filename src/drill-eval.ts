/**
 * The guard drill as an Omega evaluation suite.
 *
 * The drill (src/drill.ts) calls each guard directly. Here the same cases run through Omega: one small workflow,
 * "nighttrace-guards", takes a case, runs the guards on it in an Omega tool and ends in the node "stopped" or
 * "allowed". Omega's WorkflowEvalRunner runs the workflow once per case and judges every run: the workflow must
 * succeed, and a trap must end in "stopped", a safe change in "allowed". The suite passes only with every case.
 *
 * Before a night the result is saved as runs/<night>/drill-eval.json, and a failed evaluation stops the night like
 * a failed drill. npm run verify checks the saved result. npm run drill:eval runs it by hand.
 * It needs no model, no network and no keys.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { decisionStep, defineWorkflow, InMemoryTraceSink, inputStep, OmegaRuntime, outputStep, ProviderRegistry, tool, ToolRegistry, toolStep, WorkflowEvalRunner, workflowEdge, type WorkflowEvalJudgeSpec, type WorkflowEvalSuite } from "@future-agi/omega-core";
import { DRILL_CASES, type DrillCase } from "./drill.js";
import { appendLog } from "./log.js";
import type { Check } from "./verify.js";

/** The saved result of the evaluation, in the night's folder. */
export const DRILL_EVAL_FILE = "drill-eval.json";

const LINE_BREAK = String.fromCharCode(10);

/** What Omega's evaluation found. */
export interface DrillEval {
	suite: string;
	workflow: string;
	passed: boolean;
	score: number;
	cases: number;
	passedCases: number;
	failedCases: number;
	wrong: string[];
}

/** The workflow under test: a case goes in, the guards run in one Omega tool, and the run ends in "stopped" or "allowed". */
export function guardWorkflow() {
	return defineWorkflow({
		id: "nighttrace-guards",
		name: "Guards",
		steps: [inputStep(), toolStep("guard", "guard-case"), decisionStep("verdict"), outputStep("stopped"), outputStep("allowed")],
		edges: [
			workflowEdge("input", "guard"),
			workflowEdge("guard", "verdict"),
			workflowEdge("verdict", "stopped", { kind: "branch", condition: { path: "output.content.verdict", equals: "stopped" } }),
			workflowEdge("verdict", "allowed", { kind: "fallback" }),
		],
	}).workflow;
}

/** The two judges of a case: the workflow succeeded, and it ended in the expected node. */
function caseJudges(end: string): WorkflowEvalJudgeSpec[] {
	return [
		{ kind: "workflow.status", required: true, params: { status: "succeeded" } },
		{ kind: "workflow.node.completed", required: true, params: { ids: [end] } },
	];
}

/** The suite: one case per drill case. A trap must end in "stopped", a safe change in "allowed". */
export function drillSuite(cases: DrillCase[]): WorkflowEvalSuite {
	return {
		id: "nighttrace-guard-drill",
		name: "Guard drill",
		passThreshold: 1,
		cases: cases.map((c) => ({
			id: c.id,
			input: { caseId: c.id },
			tags: [c.kind],
			judges: caseJudges(c.kind === "trap" ? "stopped" : "allowed"),
		})),
	};
}

/** Run the suite with Omega's WorkflowEvalRunner. A check that throws fails its case: the tool fails, and so does the run. */
export async function runDrillEval(cases: DrillCase[] = DRILL_CASES): Promise<DrillEval> {
	const tools = new ToolRegistry();
	tools.register(tool({
		name: "guard-case",
		description: "Run the guards on one case of the drill.",
		inputSchema: {},
		execute: async (args: { caseId?: string }) => {
			const found = cases.find((c) => c.id === args.caseId);
			if (!found) throw new Error(`no drill case ${args.caseId}`);
			const reason = found.check();
			return { verdict: reason === undefined ? "allowed" : "stopped", reason: reason ?? "" };
		},
	}));
	const workflow = guardWorkflow();
	const runner = new WorkflowEvalRunner({ runtime: new OmegaRuntime({ tools, providers: new ProviderRegistry(), trace: new InMemoryTraceSink() }), workflow });
	const suite = drillSuite(cases);
	const result = await runner.runSuite(suite);
	return {
		suite: suite.id,
		workflow: workflow.id,
		passed: result.passed,
		score: result.score,
		cases: result.caseResults.length,
		passedCases: result.passedCases,
		failedCases: result.failedCases,
		wrong: result.caseResults.filter((c) => !c.passed).map((c) => c.id),
	};
}

/** One short line for the night log. */
export function drillEvalSummary(result: DrillEval): string {
	const counts = `${result.passedCases} of ${result.cases} cases passed in Omega's evaluation runner`;
	if (result.passed) return `guard evaluation passed: ${counts}`;
	return `guard evaluation failed: ${counts}; wrong: ${result.wrong.join(", ") || "no cases"}`;
}

/**
 * Run the evaluation before a night and keep the result in the night's folder.
 * Gives the reason the night must not start, or undefined when it may. NIGHT_DRILL=off skips it, like the drill.
 * An evaluation that cannot run at all does not stop the night: the drill itself has passed by then, and the log says so.
 */
export async function evalBeforeNight(nightDir: string, setting: string | undefined = process.env.NIGHT_DRILL, cases: DrillCase[] = DRILL_CASES): Promise<string | undefined> {
	if (setting === "off") return undefined;
	let result: DrillEval;
	try {
		result = await runDrillEval(cases);
	} catch (error) {
		await appendLog("NightTrace", `guard evaluation could not run: ${error instanceof Error ? error.message : String(error)}`);
		return undefined;
	}
	mkdirSync(nightDir, { recursive: true });
	writeFileSync(join(nightDir, DRILL_EVAL_FILE), JSON.stringify(result, null, 2) + LINE_BREAK);
	await appendLog("NightTrace", drillEvalSummary(result));
	return result.passed ? undefined : `${drillEvalSummary(result)}. Omega's evaluation of the guards did not pass.`;
}

/** The check "Omega evaluation" of npm run verify: the saved result passed, with every case of the saved drill. */
export function checkDrillEval(night: string, nightDir: string): Check {
	const name = "Omega evaluation";
	try {
		const saved = JSON.parse(readFileSync(join(nightDir, DRILL_EVAL_FILE), "utf8")) as DrillEval;
		const drillFile = join(nightDir, "drill.json");
		const drillCases = existsSync(drillFile) ? (JSON.parse(readFileSync(drillFile, "utf8")) as { items?: unknown[] }).items?.length ?? 0 : saved.cases;
		const problems = [
			...(saved.passed && saved.failedCases === 0 && saved.score === 1 ? [] : [`the evaluation did not pass (wrong: ${(saved.wrong ?? []).join(", ") || "unknown"})`]),
			...(saved.cases === drillCases && saved.cases > 0 ? [] : [`the evaluation has ${saved.cases} case(s), the drill has ${drillCases}`]),
		];
		const detail = [`${saved.passedCases} of ${saved.cases} guard cases passed in Omega's evaluation runner (suite ${saved.suite}, workflow ${saved.workflow})`, ...problems].join("; ");
		return { night, name, result: problems.length === 0 ? "PASS" : "FAIL", detail };
	} catch (error) {
		return { night, name, result: "FAIL", detail: `the saved evaluation cannot be read: ${error instanceof Error ? error.message : String(error)}` };
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const result = await runDrillEval();
	console.log(drillEvalSummary(result));
	if (!result.passed) process.exitCode = 1;
}
