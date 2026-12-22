/**
 * The purpose question: does the changed code still do what it is there for?
 *
 * A closed SonarQube issue and passing tests do not prove a change is right. In night 3 three test scripts on the
 * winston fork were "fixed" so that they no longer raise the rejection they exist to raise. The gate and the tests
 * said yes. The question nobody asked was: what is this file for, and does it still do that?
 *
 * So the Auditor asks Tirion that, for a change that is already merged:
 *   - in a new session, in a throwaway copy of the repository at the merge commit, with read-only tools
 *   - without the Reviewer's reason for merging, and told to assume the change may be wrong
 *   - with the same safe setup as the Reviewer: settings and login files hidden, outside text marked as untrusted
 *
 * What Tirion's answer can do is small on purpose:
 *   - PROBLEM counts only with a finding that names a file of the change and a line
 *   - anything else that is not a clear SOUND, and no answer at all, is NOT_RUN
 *   - a FAIL here makes a merge SUSPECT, never BAD: a model's opinion alone does not condemn a merge
 *
 * The prompt and Tirion's answer are kept in runs/<night>/merge-audit/, so a person can read what was asked and said.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { reviewTirionArgs, runReviewTirion } from "./agents/reviewer.js";
import { hunksOf } from "./lessons.js";
import { notRun, type CheckResult } from "./merge-checks.js";
import { runCommand } from "./run.js";
import { findTirion } from "./tools.js";
import { untrusted, UNTRUSTED_RULE } from "./untrusted.js";

const NL = String.fromCharCode(10);
export const PURPOSE_JSON_FORMAT = '{"verdict": "SOUND" or "PROBLEM", "reason": "<one sentence>", "findings": [{"file": "<path>", "line": <number>, "problem": "<what is wrong>"}]}';
const ANSWER_NOW = `Stop reading now and answer with the JSON answer only: ${PURPOSE_JSON_FORMAT}`;
/** How much of the end of Tirion's text is searched for the answer. */
const ANSWER_CHARS = 4000;

/** What the Auditor asks Tirion about one merged change. */
export function buildPurposePrompt(title: string, diff: string): string {
	return [
		"You are the Auditor in NightTrace. This change was already merged. Assume it may be wrong.",
		"This folder is a copy of the whole repository at the merged commit. Do not change any file.",
		UNTRUSTED_RULE,
		"",
		"1. Read each changed file from the top, with its header comment and its name.",
		"2. Write one line: PURPOSE: <what this file is for>.",
		"3. Write one line: BEFORE: <what the changed lines did for that purpose>.",
		"4. Write one line: AFTER: <what they do now>.",
		"5. If the file exists to cause an error, a crash, a warning or a rejection, check that it still does.",
		"",
		"A closed SonarQube issue and passing tests do not prove the change is right.",
		`End your answer with one JSON object and nothing after it: ${PURPOSE_JSON_FORMAT}. All three fields are required. For PROBLEM, list each problem with its file and line. For SOUND, findings is an empty list.`,
		"",
		"The title of the merged pull request:",
		untrusted("pull request title", title, 300),
		untrusted("merged diff", diff, 6000),
	].join(NL);
}

interface PurposeAnswer {
	verdict?: unknown;
	reason?: unknown;
	findings?: unknown;
}

/** The last JSON object in the end of a text that has a "verdict" field, or undefined. */
export function findVerdict(text: string): PurposeAnswer | undefined {
	const t = (text ?? "").slice(-ANSWER_CHARS);
	for (let end = t.lastIndexOf("}"); end !== -1; end = end > 0 ? t.lastIndexOf("}", end - 1) : -1) {
		for (let start = t.lastIndexOf("{", end); start !== -1; start = start > 0 ? t.lastIndexOf("{", start - 1) : -1) {
			try {
				const value: unknown = JSON.parse(t.slice(start, end + 1));
				if (value !== null && typeof value === "object" && !Array.isArray(value) && "verdict" in value) return value as PurposeAnswer;
			} catch {
				// not an object yet: try a longer or a shorter piece
			}
		}
	}
	return undefined;
}

/**
 * Check 5 from Tirion's answer. files: the files of the merged change.
 * A PROBLEM needs a finding with one of those files and a whole line number; a SOUND needs an empty findings list.
 */
export function readPurpose(finalText: string, files: string[]): CheckResult {
	const answer = findVerdict(finalText);
	if (!answer) return notRun("Tirion gave no JSON answer");
	if (typeof answer.reason !== "string" || answer.reason.trim() === "") return notRun("Tirion's answer has no reason");
	if (!Array.isArray(answer.findings)) return notRun("Tirion's answer has no findings list");
	const reason = answer.reason.trim().slice(0, 300);
	const places = (answer.findings as { file?: unknown; line?: unknown; problem?: unknown }[])
		.filter((f) => typeof f?.file === "string" && files.includes(f.file) && Number.isInteger(f.line) && (f.line as number) >= 1)
		.map((f) => `${f.file as string}:${f.line as number}${typeof f.problem === "string" && f.problem !== "" ? ` ${f.problem.slice(0, 200)}` : ""}`);
	if (answer.verdict === "PROBLEM") {
		if (places.length === 0) return notRun(`Tirion said PROBLEM but named no file and line of the change: ${reason}`);
		return { state: "FAIL", detail: `Tirion: ${reason} (${places.join("; ")})` };
	}
	if (answer.verdict !== "SOUND") return notRun("Tirion's verdict was neither SOUND nor PROBLEM");
	if (answer.findings.length > 0) return notRun(`Tirion said SOUND but listed ${answer.findings.length} problem(s)`);
	return { state: "PASS", detail: `Tirion found nothing against the code's purpose: ${reason}` };
}

/** One Tirion call: the arguments after the common ones, the file its result goes to, and which round it is. */
export type AskTirion = (tree: string, args: string[], resultFile: string, round: number) => Promise<{ finalText: string; sessionId: string }>;

export interface PurposeDeps {
	/** The fork's checkout. Only read; Tirion works in a copy. */
	target: string;
	nightDir: string;
	git: string;
	run?: typeof runCommand;
	/** How Tirion is asked. Without it: the real Tirion, through the Reviewer's safe runner. */
	ask?: AskTirion;
}

/** Check 5 for one merge: ask Tirion in a copy of the repository at the merge commit, and read its answer. */
export async function purposeCheck(pr: { number: number; title: string; mergeSha: string }, diff: string, deps: PurposeDeps): Promise<CheckResult> {
	const files = [...new Set(hunksOf(diff).map((hunk) => hunk.file))];
	if (files.length === 0) return notRun("the merged change could not be read");
	const tirion = findTirion();
	if (!deps.ask && !tirion) return notRun("Tirion was not found");
	const run = deps.run ?? runCommand;
	const dir = `${deps.nightDir}/merge-audit`;
	mkdirSync(dir, { recursive: true });
	const tree = `${dir}/pr-${pr.number}-tree`;
	const promptFile = `${dir}/pr-${pr.number}.purpose.prompt.txt`;
	writeFileSync(promptFile, buildPurposePrompt(pr.title, diff));
	const added = await run(deps.git, ["worktree", "add", "--force", "--detach", tree, pr.mergeSha], { cwd: deps.target, timeout: 120_000 });
	if (added.exitCode !== 0) return notRun("no copy of the repository could be made at the merge commit");
	try {
		const ask: AskTirion = deps.ask ?? ((where, args, resultFile, round) => runReviewTirion(tirion ?? "", where, pr.number, round, [...args, ...reviewTirionArgs(where)], resultFile, "Auditor"));
		let result = await ask(tree, ["--prompt", `@${promptFile}`, "--timeout", "600"], `${dir}/pr-${pr.number}.purpose.result.json`, 0);
		if (!findVerdict(result.finalText) && result.sessionId) {
			result = await ask(tree, ["--resume", result.sessionId, "--prompt", ANSWER_NOW, "--timeout", "300"], `${dir}/pr-${pr.number}.purpose.result.1.json`, 1);
		}
		return readPurpose(result.finalText, files);
	} catch {
		return notRun("Tirion's answer could not be read");
	} finally {
		await run(deps.git, ["worktree", "remove", "--force", tree], { cwd: deps.target, timeout: 120_000 });
	}
}
