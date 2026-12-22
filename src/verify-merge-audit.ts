/**
 * npm run verify's check of the Auditor's records: the check "Merge audit".
 *
 *   - merge-audit.json can be read
 *   - every verdict is the one the code gives for the record's own checks, and so is "should be undone":
 *     a verdict changed by hand is found
 *   - every lesson proposal has its proof, and the proof passes when it is run again from the kept input
 *   - every pull request that undoes a merge was asked for by an audit of this night
 *
 * The check runs only for a night that has a merge-audit.json.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readEffects } from "./effects.js";
import { proveSafely, PROPOSAL_DIR, type ProofInput } from "./lesson-proposal.js";
import type { Proof } from "./lessons.js";
import { AUDIT_FILE, CHECK_NAMES, needsRevert, verdictOf, type MergeAudit } from "./merge-checks.js";
import type { Check } from "./verify.js";

const NAME = "Merge audit";
const STATES = ["PASS", "FAIL", "NOT_RUN", "NOT_APPLICABLE"];

/** True for a night that kept the Auditor's records. */
export function hasMergeAudit(nightDir: string): boolean {
	return existsSync(join(nightDir, AUDIT_FILE));
}

/** What is wrong with one record, in words. */
export function recordProblems(audit: MergeAudit): string[] {
	const where = `#${audit?.pr}`;
	if (!audit || typeof audit !== "object" || !audit.checks || !CHECK_NAMES.every((name) => STATES.includes(audit.checks[name]?.state))) return [`${where}: the record has not all five checks`];
	const problems: string[] = [];
	const verdict = verdictOf(audit.checks);
	if (audit.verdict !== verdict) problems.push(`${where}: the verdict says ${audit.verdict}, and its checks give ${verdict}`);
	if (audit.needsRevert !== needsRevert(audit.checks)) problems.push(`${where}: "should be undone" is ${audit.needsRevert}, and its checks give ${needsRevert(audit.checks)}`);
	return problems;
}

/** What is wrong with the lesson proposals of a night; "count" is how many there are. */
export function proposalProblems(nightDir: string, prove: (input: ProofInput) => Proof = proveSafely): { count: number; problems: string[] } {
	const dir = join(nightDir, PROPOSAL_DIR);
	if (!existsSync(dir)) return { count: 0, problems: [] };
	const names = readdirSync(dir).filter((file) => file.endsWith(".json") && !file.endsWith(".proof.json")).map((file) => file.slice(0, -5)).sort((a, b) => a.localeCompare(b));
	const problems: string[] = [];
	for (const name of names) {
		try {
			const lesson: unknown = JSON.parse(readFileSync(join(dir, `${name}.json`), "utf8"));
			const kept = JSON.parse(readFileSync(join(dir, `${name}.proof.json`), "utf8")) as { input?: ProofInput };
			if (!kept.input) problems.push(`the proposal ${name} has no input for its proof`);
			else if (!prove({ ...kept.input, lesson }).pass) problems.push(`the proof of the proposal ${name} does not pass when it is run again`);
		} catch {
			problems.push(`the proposal ${name} or its proof cannot be read`);
		}
	}
	return { count: names.length, problems };
}

/** The check "Merge audit". */
export function checkMergeAudit(night: string, nightDir: string, prove: (input: ProofInput) => Proof = proveSafely): Check {
	let audits: MergeAudit[];
	try {
		const list: unknown = JSON.parse(readFileSync(join(nightDir, AUDIT_FILE), "utf8"));
		if (!Array.isArray(list)) throw new Error("it is not a list");
		audits = list as MergeAudit[];
	} catch (error) {
		return { night, name: NAME, result: "FAIL", detail: `${AUDIT_FILE} cannot be read: ${error instanceof Error ? error.message : String(error)}` };
	}
	const proposals = proposalProblems(nightDir, prove);
	let undone: string[] = [];
	let ledger: string[] = [];
	try {
		undone = readEffects(nightDir).filter((effect) => effect.stage === "revert-pr").map((effect) => effect.job);
	} catch {
		ledger = ["the side-effect ledger cannot be read"];
	}
	const asked = new Set(audits.filter((audit) => audit?.needsRevert === true).map((audit) => `revert-pr-${audit.pr}`));
	const problems = [
		...audits.flatMap(recordProblems),
		...proposals.problems,
		...ledger,
		...undone.filter((job) => !asked.has(job)).map((job) => `a pull request that undoes a merge was opened (${job}), and no audit asks for it`),
	];
	const tally = (verdict: string) => audits.filter((audit) => audit?.verdict === verdict).length;
	const byPerson = audits.filter((audit) => audit?.markedBy === "person").length;
	const detail = [
		`${audits.length} merged pull request(s) rechecked: ${tally("SOUND")} sound, ${tally("SUSPECT")} suspect, ${tally("BAD")} bad, ${tally("UNKNOWN")} not decided, every verdict given again by code`,
		`${asked.size} should be undone by the checks, ${byPerson} marked as wrong by a person`,
		`${proposals.count} lesson proposal(s), each proved again`,
		`${undone.length} pull request(s) that undo a merge, each asked for by an audit`,
		...problems.slice(0, 5),
	].join("; ");
	return { night, name: NAME, result: problems.length === 0 ? "PASS" : "FAIL", detail };
}
