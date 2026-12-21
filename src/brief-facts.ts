/**
 * More Morning Brief facts for the email: when the night process stopped and where it went on,
 * why jobs were skipped (in groups), and the short date and night name of the banner.
 */
import { existsSync, readFileSync } from "node:fs";
import type { NightStart } from "./starts.js";
import { STILL_RUNNING_TEXT } from "./leftovers.js";

/** The steps of a job, in the order the Jobs agent runs them. */
export const JOB_STEPS = ["branch", "fix", "test", "guard", "push", "gate"];

/** One stop of the night process: when it stopped, how many seconds later it started again, and the job step it went on from. */
export interface Restart {
	stoppedAt: string;
	seconds: number;
	step?: string;
}

/** The time at the start of a log line ("2026-12-21T00:01:03+05:30, Jobs, ..."). */
function lineTime(line: string): string {
	const comma = line.indexOf(",");
	return comma === -1 ? "" : line.slice(0, comma);
}

/** Times of the "the night process ended" lines in the runner's watch log (runs/<night>-watch.log); none without that file. */
function endTimes(nightDir: string): string[] {
	const path = `${nightDir}-watch.log`;
	if (!existsSync(path)) return [];
	return readFileSync(path, "utf8").split("\n").filter((l) => l.includes(" the night process ended")).map((l) => l.split(" ")[0]);
}

/**
 * One Restart for each start after the first. The stop time is the last "ended" line of the watch log before the start,
 * or else the last night log line before it. The step is the first "<job>: resume at <step>" line of that start.
 */
export function restarts(nightDir: string, starts: NightStart[], logLines: string[]): Restart[] {
	const ends = endTimes(nightDir);
	// The line a new start writes about programs the stopped night left running is not a stop time.
	const times = logLines.map((l) => (l.includes(STILL_RUNNING_TEXT) ? "" : lineTime(l)));
	const result: Restart[] = [];
	for (let i = 1; i < starts.length; i++) {
		const from = starts[i - 1].at;
		const at = starts[i].at;
		const until = starts[i + 1]?.at ?? "9999";
		const before = (t: string) => t !== "" && t >= from && t < at;
		const stoppedAt = ends.filter(before).at(-1) ?? times.filter(before).at(-1) ?? at;
		const resume = logLines.find((l, k) => times[k] >= at && times[k] < until && l.includes(": resume at "));
		const step = resume?.slice(resume.lastIndexOf(": resume at ") + ": resume at ".length).trim();
		const seconds = Math.max(0, Math.round((Date.parse(at) - Date.parse(stoppedAt)) / 1000));
		result.push(step ? { stoppedAt, seconds, step } : { stoppedAt, seconds });
	}
	return result;
}

/** Test runs counted from the night log ("<job>: test run 1/3 failed"), so a failed run before a retry counts too. */
export function testRunsInLog(logLines: string[]): { passed: number; run: number } {
	let passed = 0;
	let run = 0;
	for (const line of logLines) {
		const m = / test run \d+\/\d+ (passed|failed)/.exec(line);
		if (!m) continue;
		run++;
		if (m[1] === "passed") passed++;
	}
	return { passed, run };
}

/** "11:38 PM" from an ISO time, read from its own text, so it stays in the night's time zone. */
export function clockText(iso: string): string {
	const hour = Number(iso.slice(11, 13));
	const twelve = hour % 12 === 0 ? 12 : hour % 12;
	return `${twelve}:${iso.slice(14, 16)} ${hour < 12 ? "AM" : "PM"}`;
}

/** "step 2 of 6 (fix)" for a known step, or "step <name>". */
export function stepText(step: string): string {
	const i = JOB_STEPS.indexOf(step);
	return i === -1 ? `step ${step}` : `step ${i + 1} of ${JOB_STEPS.length} (${step})`;
}

/** Skip reason groups: a test on the reason, and the words for one job and for more jobs. */
const SKIP_GROUPS: { match: (r: string) => boolean; one: string; many: string }[] = [
	{ match: (r) => /needs Node \d+/.test(r), one: "needs a newer Node", many: "need a newer Node" },
	{ match: (r) => r.includes("npm install failed"), one: "failed to install", many: "failed to install" },
	{ match: (r) => r.includes("out-of-scope"), one: "out of scope", many: "out of scope" },
	{ match: (r) => r.includes("test"), one: "failed the tests", many: "failed the tests" },
];

/** The skip reasons counted by group, the biggest group first: "8 need a newer Node, 2 failed to install". */
export function skipSummary(reasons: string[]): string {
	const counts = new Map<number, number>();
	for (const r of reasons) {
		const g = SKIP_GROUPS.findIndex((x) => x.match(r));
		const key = g === -1 ? SKIP_GROUPS.length : g;
		counts.set(key, (counts.get(key) ?? 0) + 1);
	}
	return [...counts.entries()]
		.sort((a, b) => b[1] - a[1] || a[0] - b[0])
		.map(([key, n]) => {
			const g = SKIP_GROUPS[key];
			if (!g) return n === 1 ? "1 for another reason" : `${n} for other reasons`;
			return `${n} ${n === 1 ? g.one : g.many}`;
		})
		.join(", ");
}

const SHORT_MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

/** "DEC 21" from an ISO time. */
export function shortDay(iso: string): string {
	const month = SHORT_MONTHS[Number(iso.slice(5, 7)) - 1];
	return month ? `${month} ${Number(iso.slice(8, 10))}` : iso.slice(0, 10);
}

/** "NIGHT 03" for a folder named night3; any other name in capitals. */
export function nightLabel(night: string): string {
	const m = /^night(\d+)$/i.exec(night);
	return m ? `NIGHT ${m[1].padStart(2, "0")}` : night.toUpperCase();
}

/** What Omega recorded for the night: workflow runs, steps, tool runs and checkpoints (trace.json), and journal entries (journal.jsonl). */
export interface OmegaFacts {
	workflows: number;
	steps: number;
	tools: number;
	checkpoints: number;
	journal: number;
}

/** Omega's own record of the night, counted from its trace and its journal; undefined without a trace, or when the trace is not a list of events. */
export function omegaFacts(nightDir: string): OmegaFacts | undefined {
	const tracePath = `${nightDir}/trace.json`;
	if (!existsSync(tracePath)) return undefined;
	let events: { kind?: string }[];
	try {
		const parsed: unknown = JSON.parse(readFileSync(tracePath, "utf8"));
		if (!Array.isArray(parsed)) return undefined;
		events = parsed as { kind?: string }[];
	} catch {
		return undefined;
	}
	const count = (kind: string) => events.filter((e) => e.kind === kind).length;
	// The journal has one JSON object per line, so each entry is a line that starts with "{"
	const journalPath = `${nightDir}/journal.jsonl`;
	const journal = existsSync(journalPath) ? (readFileSync(journalPath, "utf8").match(/^[{]/gm) ?? []).length : 0;
	return { workflows: count("workflow.started"), steps: count("workflow.step.started"), tools: count("tool.started"), checkpoints: count("workflow.checkpointed"), journal };
}
