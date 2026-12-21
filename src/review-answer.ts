/**
 * The Reviewer's fixed input and Tirion's answer.
 * - checkerRecord: the Checker's evidence for the pull request's latest commit (jobs/<id>.job.json), given to Tirion as fixed facts.
 *   Without evidence for that exact commit, Tirion is not asked and the pull request waits for a person.
 * - readReview: Tirion answers with one JSON object. Only a valid MERGE with no findings merges. No JSON, bad JSON,
 *   another decision or a MERGE that lists problems keeps the pull request for a person. A KEEP names the file and line of each problem.
 * The idea comes from the ECC project's orch-review skill (MIT): a fixed input record, a JSON answer, and keep when unsure. No ECC code or text is copied.
 */
import { existsSync, readFileSync } from "node:fs";
import { verifiedByEvidence, type JobEvidence } from "./evidence.js";

/** The JSON answer Tirion gives at the end of a review. */
export const REVIEW_JSON_FORMAT = '{"decision": "MERGE" or "KEEP", "reason": "<short reason>", "findings": [{"file": "<path>", "line": <number>, "problem": "<what is wrong>"}]}';

/** The answer rule in the review prompt. */
export const REVIEW_JSON_RULE = `End your answer with one JSON object and nothing after it: ${REVIEW_JSON_FORMAT}. For KEEP, list each problem with its file and line. For MERGE, findings is []. Any other answer counts as KEEP.`;

/** Tirion's answer before it is checked. */
export interface ReviewAnswer {
	decision?: unknown;
	reason?: unknown;
	findings?: unknown;
}

/** How much of the end of Tirion's text is searched for the answer. */
const ANSWER_CHARS = 4000;

/** A JSON object, or undefined when the text is not one. */
function parseObject(text: string): ReviewAnswer | undefined {
	try {
		const value: unknown = JSON.parse(text);
		return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as ReviewAnswer) : undefined;
	} catch {
		return undefined;
	}
}

/** The last JSON object in the end of a text that has a "decision" field, or undefined. */
export function findAnswer(text: string): ReviewAnswer | undefined {
	const t = (text ?? "").slice(-ANSWER_CHARS);
	for (let end = t.lastIndexOf("}"); end !== -1; end = end > 0 ? t.lastIndexOf("}", end - 1) : -1) {
		for (let start = t.lastIndexOf("{", end); start !== -1; start = start > 0 ? t.lastIndexOf("{", start - 1) : -1) {
			const value = parseObject(t.slice(start, end + 1));
			if (value && "decision" in value) return value;
		}
	}
	return undefined;
}

/** "lib/a.js:12 problem" for each finding that has a file and a whole line number. */
function places(findings: unknown): string[] {
	if (!Array.isArray(findings)) return [];
	const out: string[] = [];
	for (const f of findings as { file?: unknown; line?: unknown; problem?: unknown }[]) {
		if (typeof f?.file !== "string" || f.file === "" || !Number.isInteger(f.line) || (f.line as number) < 1) continue;
		const where = `${f.file}:${f.line as number}`;
		out.push(typeof f.problem === "string" && f.problem !== "" ? `${where} ${f.problem}` : where);
	}
	return out;
}

/** Tirion's review as merge or keep, from its JSON answer. Only a valid MERGE with no findings merges. */
export function readReview(finalText: string): { merge: boolean; reason: string } {
	const answer = findAnswer(finalText);
	if (!answer) return { merge: false, reason: "Tirion gave no JSON answer" };
	const reason = typeof answer.reason === "string" && answer.reason.trim() !== "" ? answer.reason.trim().slice(0, 300) : "no reason given";
	const found = places(answer.findings);
	const listed = Array.isArray(answer.findings) ? answer.findings.length : 0;
	if (answer.decision === "MERGE") {
		if (listed === 0) return { merge: true, reason };
		return { merge: false, reason: `Tirion answered MERGE but listed ${listed} problem(s): ${found.length > 0 ? found.join("; ") : reason}` };
	}
	if (answer.decision !== "KEEP") return { merge: false, reason: "Tirion's decision was neither MERGE nor KEEP" };
	return { merge: false, reason: found.length > 0 ? `${reason} (${found.join("; ")})` : `${reason} (Tirion named no file and line)` };
}

/** Fixed lines for the review prompt from the Checker's evidence, or the problem that keeps the pull request for a person. */
export function recordLines(evidence: JobEvidence | undefined, headSha: string): { text: string; problem?: string } {
	if (!evidence) return { text: "", problem: "the Checker kept no evidence for this pull request tonight" };
	const short = headSha.slice(0, 7);
	if (evidence.sha !== headSha) {
		return { text: "", problem: `the Checker's evidence is for commit ${String(evidence.sha).slice(0, 7)}, not the PR's latest commit ${short}` };
	}
	if (!verifiedByEvidence(evidence)) {
		return { text: "", problem: `the Checker's evidence for commit ${short} does not show 3 passing test runs, the guard and the gate` };
	}
	return {
		text: [
			`commit: ${evidence.sha}`,
			`tests: ${evidence.tests.passed} of ${evidence.tests.runs} runs of npm test passed`,
			`guard (fake fixes, weakened tests, files out of scope): ${evidence.guard}`,
			`SonarQube quality gate on this commit: ${evidence.sonar}`,
			`checked at: ${evidence.checkedAt}`,
		].join("\n"),
	};
}

/** The Checker's record for a pull request's latest commit, read from this night's job record (jobs/<id>.job.json). */
export function checkerRecord(nightDir: string, headRefName: string, headSha: string): { text: string; problem?: string } {
	const file = `${nightDir}/jobs/${headRefName.slice("nighttrace/".length)}.job.json`;
	try {
		const evidence = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")).evidence as JobEvidence | undefined) : undefined;
		return recordLines(evidence, headSha);
	} catch {
		return { text: "", problem: "the Checker's record could not be read" };
	}
}
