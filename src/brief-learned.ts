/**
 * "What I learned last night" in the Morning Brief.
 *
 * The Auditor rechecks merges in the night (src/audit-step.ts) and keeps three records in the night's folder:
 *   - merge-audit.json     one record per rechecked merge, with a verdict that code gave
 *   - lesson-proposals/    lessons Tirion proposed and code proved; each waits for a person
 *   - lesson-drill.json    the accepted lessons that guarded this night
 *
 * The Brief reads them here. Every number comes from these files, not from a model. A merge a person marked as wrong
 * is always shown as found by a person. A night without these records gets no lines, and a record that cannot be
 * read gives no line either: the Brief must never fail because of them.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readAudits, type MergeAudit } from "./merge-checks.js";
import type { BriefLine } from "./brief-lines.js";

const PROPOSAL_DIR = "lesson-proposals";
const LESSON_DRILL_FILE = "lesson-drill.json";
const MAX_SHOWN = 3;

export interface LearnedFacts {
	audited: number;
	sound: number;
	suspect: number;
	bad: number;
	unknown: number;
	/** The merges that should be undone, and who found each. */
	undo: { repo: string; pr: number; finding: string; by: "a person" | "the Auditor" }[];
	/** The lessons that wait for a person, with the result of their proof. */
	proposals: { name: string; title: string; summary: string }[];
	/** How many accepted lessons guarded the night, when the lesson drill passed. */
	lessons: number;
}

function readJson(path: string): unknown {
	try {
		return JSON.parse(readFileSync(path, "utf8"));
	} catch {
		return undefined;
	}
}

function findingOf(audit: MergeAudit): string {
	if (audit.markedBy === "person") return audit.personReason ?? "";
	return Object.values(audit.checks ?? {}).filter((check) => check.state === "FAIL").map((check) => check.detail).join("; ");
}

function proposalsOf(nightDir: string): LearnedFacts["proposals"] {
	const dir = join(nightDir, PROPOSAL_DIR);
	if (!existsSync(dir)) return [];
	const names = readdirSync(dir).filter((file) => file.endsWith(".json") && !file.endsWith(".proof.json")).map((file) => file.slice(0, -5)).sort((a, b) => a.localeCompare(b));
	return names.map((name) => {
		const lesson = readJson(join(dir, `${name}.json`)) as { title?: unknown } | undefined;
		const proof = readJson(join(dir, `${name}.proof.json`)) as { proof?: { summary?: unknown } } | undefined;
		return { name, title: typeof lesson?.title === "string" ? lesson.title : name, summary: typeof proof?.proof?.summary === "string" ? proof.proof.summary : "no proof kept" };
	});
}

/** What the night's records say, or undefined for a night that has none of them. */
export function learnedFacts(nightDir: string): LearnedFacts | undefined {
	const audits = readAudits(nightDir);
	const proposals = proposalsOf(nightDir);
	const drill = readJson(join(nightDir, LESSON_DRILL_FILE)) as { ok?: unknown; lessons?: unknown } | undefined;
	const lessons = drill?.ok === true && Array.isArray(drill.lessons) ? drill.lessons.length : 0;
	if (audits.length === 0 && proposals.length === 0 && lessons === 0) return undefined;
	const tally = (verdict: string) => audits.filter((audit) => audit.verdict === verdict).length;
	const undo = audits.filter((audit) => audit.needsRevert === true || audit.markedBy === "person").map((audit) => ({ repo: audit.repo, pr: audit.pr, finding: findingOf(audit), by: audit.markedBy === "person" ? "a person" as const : "the Auditor" as const }));
	return { audited: audits.length, sound: tally("SOUND"), suspect: tally("SUSPECT"), bad: tally("BAD"), unknown: tally("UNKNOWN"), undo, proposals, lessons };
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The lines of the block. No facts, no lines. */
export function learnedLines(facts: LearnedFacts | undefined): BriefLine[] {
	if (!facts) return [];
	const lines: BriefLine[] = [];
	if (facts.audited > 0) {
		lines.push({
			parts: [{ text: "What I learned last night: " }, { text: `${count(facts.audited, "merge", "merges")} rechecked`, bold: true }],
			note: `(${facts.sound} sound, ${facts.suspect} suspect, ${facts.bad} bad, ${facts.unknown} not decided)`,
			tone: facts.suspect + facts.bad > 0 ? "warn" : "good",
		});
	}
	for (const one of facts.undo.slice(0, MAX_SHOWN)) {
		lines.push({
			parts: [{ text: `Merged pull request #${one.pr} should be undone: `, bold: true }, { text: one.finding.slice(0, 200) }],
			note: `(found by ${one.by})`,
			tone: "warn",
			link: { text: `PR #${one.pr}`, url: `https://github.com/${one.repo}/pull/${one.pr}` },
		});
	}
	if (facts.undo.length > MAX_SHOWN) lines.push({ parts: [{ text: `${facts.undo.length - MAX_SHOWN} more merged pull request(s) should be undone` }], note: "(see merge-audit.json)", tone: "warn" });
	if (facts.proposals.length > 0) {
		lines.push({
			parts: [{ text: `${count(facts.proposals.length, "lesson waits", "lessons wait")} for you: ` }, { text: facts.proposals.slice(0, MAX_SHOWN).map((proposal) => proposal.title).join("; "), bold: true }],
			note: `(${facts.proposals[0].summary}; a person accepts it with npm run lessons)`,
			tone: "warn",
		});
	}
	if (facts.lessons > 0) lines.push({ parts: [{ text: `${count(facts.lessons, "lesson", "lessons")} from earlier nights guarded this night` }], note: "(each still stops the mistake it was learned from)", tone: "good" });
	return lines;
}
