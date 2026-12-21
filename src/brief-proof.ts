/**
 * Three more facts for the Morning Brief, each read from what the night saved:
 *   - the proof receipts Omega's store holds for the night (receipts.json), counted by status
 *   - the approvals Omega holds for a person (pauses.json), and how many answers resumed their waiting run
 *   - the longest stretch the night process ran without a stop
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Restart } from "./brief-facts.js";
import { readPauses } from "./pauses.js";
import { RECEIPTS_FILE } from "./receipts.js";
import type { NightStart } from "./starts.js";

/** The night's proof receipts by status. */
export interface ReceiptFacts {
	total: number;
	passed: number;
	warning: number;
	failed: number;
}

/** The night's approvals by state, and how many answers resumed the waiting Omega run from its checkpoint. */
export interface ApprovalFacts {
	waiting: number;
	approved: number;
	declined: number;
	resumed: number;
}

/** The receipts of the night, counted; undefined when the night saved none or the file cannot be read. */
export function receiptFacts(nightDir: string): ReceiptFacts | undefined {
	try {
		const records: unknown = (JSON.parse(readFileSync(join(nightDir, RECEIPTS_FILE), "utf8")) as { records?: unknown }).records;
		if (!Array.isArray(records) || records.length === 0) return undefined;
		const count = (status: string) => records.filter((r: { status?: unknown }) => r?.status === status).length;
		return { total: records.length, passed: count("passed"), warning: count("warning"), failed: count("failed") };
	} catch {
		return undefined;
	}
}

/** The approvals of the night, counted; undefined when the night asked for none. */
export function approvalFacts(nightDir: string): ApprovalFacts | undefined {
	const approvals = readPauses(nightDir).filter((p) => p.kind === "approval");
	if (approvals.length === 0) return undefined;
	const count = (status: string) => approvals.filter((p) => p.status === status).length;
	return { waiting: count("waiting"), approved: count("approved"), declined: count("declined"), resumed: approvals.filter((p) => p.resumed).length };
}

/** The longest time in ms from a start of the night process to its next stop, or to nowMs for the last start. */
export function longestStretchMs(starts: NightStart[], stops: Restart[], nowMs: number): number {
	let longest = 0;
	for (let i = 0; i < starts.length; i++) {
		const stopped = stops[i] ? Date.parse(stops[i].stoppedAt) : nowMs;
		longest = Math.max(longest, (Number.isNaN(stopped) ? nowMs : stopped) - starts[i].ms);
	}
	return longest;
}
