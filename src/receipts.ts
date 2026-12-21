/**
 * Proof receipts: every job that reaches an end gets one Omega evidence receipt, kept by Omega's own store.
 *
 * A receipt says what was checked on the job's commit and how the job ended:
 *   - tests: the test runs the Checker made on that commit (3 runs that all pass, or the check fails)
 *   - guard: the Checker's guard (fake fixes, weakened tests, switched-off checks, files out of scope)
 *   - sonarqube-gate: SonarQube's quality gate on the pull request, read after it analysed exactly that commit
 *   - outcome: merged, left for a person, or given up, with the reason
 * Omega makes the receipt (createOmegaEvidenceProofReceipt) and puts a sha256 of its content into it, so a receipt
 * that is changed later no longer matches. Omega's FileOmegaProofReceiptStore keeps them in runs/<night>/receipts.json.
 *
 * A receipt is passed only for a merged job whose evidence is complete (src/evidence.ts). A merged job without
 * complete evidence gets a warning, never a pass. A check that did not run is skipped, never passed.
 * The receipts step runs at the end of every round and before the morning report, as an Omega tool. A job gets one
 * receipt per end it reaches: a pull request that waits for a person and is merged later has two.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename } from "node:path";
import { createOmegaEvidenceProofReceipt, FileOmegaProofReceiptStore, tool } from "@future-agi/omega-core";
import type { OmegaEvidenceProofReceiptInput, OmegaProofReceiptStatus } from "@future-agi/omega-core";
import { REQUIRED_TEST_RUNS, verifiedByEvidence } from "./evidence.js";
import type { CheckResult, JobEvidence } from "./evidence.js";
import { appendLog } from "./log.js";

/** What a receipt needs from a job's record (jobs/<id>.job.json). */
export interface ReceiptJob {
	id: string;
	kind?: string;
	title?: string;
	status: string;
	prNumber?: number;
	commitHash?: string;
	guardDetails?: string;
	gaveUpReason?: string;
	evidence?: JobEvidence;
}

/** The ends a job can reach. A job that still waits for SonarQube has not ended. */
export const ENDED = ["merged", "ready-for-review", "gave-up"];

const RESULT: Record<CheckResult, OmegaProofReceiptStatus> = { PASS: "passed", FAIL: "failed", NOT_RUN: "skipped" };

/** The name of the receipts file in a night's folder. */
export const RECEIPTS_FILE = "receipts.json";

/** One receipt per job and end. */
export function receiptId(night: string, job: ReceiptJob): string {
	return `${night}:${job.id}:${job.status}`;
}

/** The tests check: skipped when no run is kept, passed only for 3 or more runs that all passed. */
function testsStatus(evidence: JobEvidence | undefined): OmegaProofReceiptStatus {
	if (!evidence || evidence.tests.runs === 0) return "skipped";
	return evidence.tests.runs >= REQUIRED_TEST_RUNS && evidence.tests.passed === evidence.tests.runs ? "passed" : "failed";
}

/** How the job ended, as a check: merged passes, given up fails, left for a person is a warning. */
function outcome(job: ReceiptJob): { status: OmegaProofReceiptStatus; text: string } {
	if (job.status === "merged") return { status: "passed", text: "merged after the checks on this commit" };
	if (job.status === "gave-up") return { status: "failed", text: job.gaveUpReason ?? "given up, no reason kept" };
	return { status: "warning", text: "the pull request waits for a person" };
}

/** The whole receipt: passed only for a merged job with complete evidence. */
function receiptStatus(job: ReceiptJob): OmegaProofReceiptStatus {
	if (job.status === "gave-up") return "failed";
	return job.status === "merged" && verifiedByEvidence(job.evidence) ? "passed" : "warning";
}

/** What Omega's receipt is made from, for one job. */
export function receiptInput(night: string, job: ReceiptJob): OmegaEvidenceProofReceiptInput {
	const evidence = job.evidence;
	const runs = evidence ? evidence.tests.runs : 0;
	const passed = evidence ? evidence.tests.passed : 0;
	const end = outcome(job);
	const metadata: Record<string, string | number> = { night, jobStatus: job.status };
	if (job.title) metadata.title = job.title;
	if (job.prNumber) metadata.pullRequest = job.prNumber;
	return {
		surface: `nighttrace/${night}`,
		status: receiptStatus(job),
		subject: { kind: job.kind ?? "job", id: job.id, ref: evidence?.sha ?? job.commitHash ?? "no commit" },
		checks: [
			{ id: "tests", status: testsStatus(evidence), assertions: [`${passed} of ${runs} test runs passed on this commit, ${REQUIRED_TEST_RUNS} are needed`] },
			{ id: "guard", status: evidence ? RESULT[evidence.guard] : "skipped", assertions: [job.guardDetails ?? "no guard result kept"] },
			{ id: "sonarqube-gate", status: evidence ? RESULT[evidence.sonar] : "skipped", assertions: ["SonarQube's quality gate on the pull request, read after it analysed exactly this commit"] },
			{ id: "outcome", status: end.status, assertions: [end.text] },
		],
		metadata,
	};
}

/** A job's record, or undefined when the file cannot be read as one. */
function readJob(path: string): ReceiptJob | undefined {
	try {
		const job = JSON.parse(readFileSync(path, "utf8")) as ReceiptJob;
		return typeof job.id === "string" && typeof job.status === "string" ? job : undefined;
	} catch {
		return undefined;
	}
}

/** Save a receipt for every ended job that has none yet. Gives the number of new receipts and of all receipts of the night. */
export async function saveReceipts(nightDir: string, night: string = basename(nightDir)): Promise<{ saved: number; total: number }> {
	const jobsDir = `${nightDir}/jobs`;
	if (!existsSync(jobsDir)) return { saved: 0, total: 0 };
	const store = new FileOmegaProofReceiptStore(`${nightDir}/${RECEIPTS_FILE}`);
	let saved = 0;
	const files = readdirSync(jobsDir).filter((f) => f.endsWith(".job.json")).sort((a, b) => a.localeCompare(b));
	for (const file of files) {
		const job = readJob(`${jobsDir}/${file}`);
		if (!job || !ENDED.includes(job.status)) continue;
		const id = receiptId(night, job);
		if (await store.get(id)) continue;
		const receipt = createOmegaEvidenceProofReceipt(receiptInput(night, job));
		await store.save({ id, receipt, source: "nighttrace", tags: [night, job.status] });
		saved++;
	}
	const all = await store.list();
	return { saved, total: all.length };
}

/** The receipts step as an Omega tool: the last step of every round, and the step before the morning report. */
export function createReceiptsTool(nightDir: string) {
	return tool({
		name: "receipts",
		description: "Save an Omega proof receipt for every job that reached an end and has none yet.",
		inputSchema: {},
		execute: async () => {
			const result = await saveReceipts(nightDir);
			if (result.saved > 0) await appendLog("Reporter", `${result.saved} new Omega proof receipt(s), ${result.total} in ${RECEIPTS_FILE}`);
			return { status: "ok", ...result };
		},
	});
}
