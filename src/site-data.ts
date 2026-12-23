/**
 * The facts of one night for its page on the site (src/site-page.ts).
 *
 * Everything is read from the saved run files: the job cards (runs/<night>/jobs/), the Reviewer's decisions
 * (reviews.json), the issues left to a person (needs-person.json), the night's lines in runs/night-shift.log, the
 * watch log, the Auditor's records (merge-audit.json), the repo map, and the checks of npm run verify. No model
 * writes a word of it.
 *
 * A night's lines in the log are the ones inside the time its Omega trace covers, because job names come back in
 * later nights. Times are shown as the log wrote them, in the night's own time zone.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { findingOf } from "./audit-step.js";
import { readAudits, type MergeAudit } from "./merge-checks.js";
import { readMap } from "./repo-map.js";
import { hasSeal } from "./seal.js";
import { parseWatch, verifyNight } from "./verify.js";

const NL = String.fromCharCode(10);
const MINUTE = 60000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const VERDICTS: Record<string, [string, string]> = { SOUND: ["Sound", "merged"], SUSPECT: ["Suspect", "wait"], BAD: ["Bad", "quit"], UNKNOWN: ["Not decided", ""] };
/** The path of a job, and the step of a job card that reaches each stage. */
export const STAGES = ["Picked", "Fix", "Tests", "Guard", "Pull request", "SonarQube", "Merged"];
const STEP_STAGE: Record<string, number> = { fix: 1, test: 2, guard: 3, push: 4, gate: 5 };

export type Kind = "merged" | "wait" | "quit" | "none" | "issue";
/** One line of the log: its clock time, who wrote it, and the text. */
export type LogLine = [string, string, string];
/** One number of a job: the value, what it counts, and its colour (acc, merged, wait, quit or none). */
export type Tile = [string | number, string, string];

export interface Card {
	key: string;
	kind: Kind;
	/** The clock time of the last thing that happened to it, such as "23:26". */
	time: string;
	t: number;
	title: string;
	pr?: number;
	url?: string;
	/** For a group of issues left to a person: how many places. */
	count?: number;
	/** The stage where the job stopped; 7 when it went all the way. */
	stop: number;
	/** When each stage was reached, by stage number. */
	at: Record<string, string>;
	rounds: number;
	tiles: Tile[];
	/** Why the job gave up or waits, in the words of the job card. */
	note: string;
	/** Set when the merge should be undone: what was found, and who found it. */
	undo?: string;
	files?: string[];
	log: LogLine[];
	/** The column of the timeline it falls in; -1 for none. */
	slot: number;
}

export interface Totals {
	jobs: number;
	merged: number;
	person: number;
	quit: number;
	runTime: string;
	kills: number;
	recovery: string;
	passed: number;
	checked: number;
}

export interface NightData {
	id: string;
	label: string;
	/** owner/name of the fork, or "" when the night opened no pull request. */
	repo: string;
	/** The short name of the project, such as "winston". */
	project: string;
	day: string;
	span: string;
	cards: Card[];
	people: Card[];
	hours: string[];
	rows: { name: string; kind: string; cells: number[] }[];
	proof: [string, string, string][];
	map: string[];
	sealed: boolean;
	/** An honest word about the night, from docs/site-notes.json. A person wrote it; it is the one text that is not from the run files. */
	note?: string;
	totals: Totals;
}

export interface Line {
	ms: number;
	stamp: string;
	who: string;
	text: string;
}

interface JobFile {
	id: string;
	status: string;
	kind?: string;
	title?: string;
	riskScore?: number;
	files?: string[];
	steps?: string[];
	rounds?: unknown[];
	testResults?: { passed?: boolean }[];
	prUrl?: string;
	prNumber?: number;
	gaveUpReason?: string;
	holdReason?: string;
}

function readJson(path: string): unknown {
	try {
		return JSON.parse(readFileSync(path, "utf8"));
	} catch {
		return undefined;
	}
}

/** A link is shown as a link only when it goes to github.com. */
export function safeLink(url: unknown): string | undefined {
	const text = String(url ?? "");
	return text.startsWith("https://github.com/") && !text.includes('"') && !text.includes("<") && !text.includes(" ") ? text : undefined;
}

/** The lines of runs/night-shift.log, such as "2026-12-20T23:00:04+05:30, Fixer, pkg-async: round 1". */
export function parseLog(text: string): Line[] {
	const lines: Line[] = [];
	for (const raw of text.split(NL)) {
		const parts = raw.split(", ");
		const ms = Date.parse(parts[0] ?? "");
		if (parts.length < 3 || Number.isNaN(ms)) continue;
		lines.push({ ms, stamp: parts[0] ?? "", who: parts[1] ?? "", text: parts.slice(2).join(", ") });
	}
	return lines;
}

const clock = (stamp: string) => stamp.slice(11, 16);
/** The time a stamp shows on the wall, as a number: used to put things in the columns of the timeline. */
const wall = (stamp: string) => Date.parse(`${stamp.slice(0, 19)}Z`);
const dayOf = (stamp: string) => `${Number(stamp.slice(8, 10))} ${MONTHS[Number(stamp.slice(5, 7)) - 1] ?? ""}`;
const plural = (n: number, one: string) => (n === 1 ? one : `${one}s`);

/** Which job a line is about: "Job <id>: ..." from the Lead, "PR #7 (nighttrace/<id>): ..." from the Reviewer, "<id>: ..." from the others. */
export function jobOf(line: { who: string; text: string }): { id: string; text: string } | undefined {
	if (line.who === "Reviewer") {
		const from = line.text.indexOf("(nighttrace/");
		const end = line.text.indexOf(")", from);
		return from === -1 || end === -1 ? undefined : { id: line.text.slice(from + 12, end), text: line.text };
	}
	const lead = line.who === "Lead";
	const end = line.text.indexOf(": ");
	if (end === -1 || (lead && !line.text.startsWith("Job "))) return undefined;
	return lead ? { id: line.text.slice(4, end), text: `Job ${line.text.slice(end + 2)}` } : { id: line.text.slice(0, end), text: line.text.slice(end + 2) };
}

/** A log text made fit to show: no leftover of the model's tool call, no word said twice, and a mark where the log cut it. */
export function tidy(who: string, text: string): string {
	const plain = text.replaceAll("<tool_call>", "").replace("gave up: gave-up: ", "gave up: ").trim();
	const cut = who === "Reviewer" && plain.length > 150 && !".!?)".includes(plain.at(-1) ?? ".");
	return cut ? `${plain}…` : plain;
}

function older(a: string, b: string): boolean {
	const x = a.split(".").map(Number);
	const y = b.split(".").map(Number);
	for (let i = 0; i < 3; i++) {
		if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0);
	}
	return false;
}

/**
 * A job's title in few words: "winston 3.2.1 → 3.3.0" for a package, and "SonarQube bug in logger.js" for an issue.
 * The long text of a SonarQube rule is left out: it is on SonarQube and in the pull request.
 */
export function shortTitle(kind: string, title: string, files: string[] = []): string {
	const from = title.indexOf(" from ");
	const to = title.lastIndexOf(" to ");
	if (kind === "package-update" && title.startsWith("Update ") && from !== -1 && to > from) {
		const was = title.slice(from + 6, to).trim();
		const next = title.slice(to + 4).trim();
		const arrow = was !== "" && older(next, was) ? "↓" : "→";
		return [title.slice(7, from), was, arrow, next].filter((word) => word !== "").join(" ");
	}
	if (!title.startsWith("Fix SonarQube ") || !title.includes("): ")) return title;
	const type = (title.slice(14).split(" ")[0] ?? "issue").toLowerCase().replaceAll("_", " ");
	const file = basename(files[0] ?? "");
	return file === "" ? `SonarQube ${type}` : `SonarQube ${type} in ${file}`;
}

/** Why a job gave up, in two words for a tile. */
export function shortReason(reason: string): string {
	const node = reason.indexOf("needs Node ");
	if (node !== -1) return `Node ${reason.slice(node + 11).split(",")[0] ?? ""}`;
	if (reason.includes("npm install failed")) return "npm failed";
	if (reason.includes("quality gate")) return "Gate failed";
	if (reason.includes("tests fail")) return "Tests failed";
	if (reason.includes("guard")) return "Guard stop";
	return reason.includes("Tirion") ? "Tirion error" : "Gave up";
}

function kindOf(status: string, review: string | undefined): Kind {
	if (status === "merged" || review === "merge") return "merged";
	if (status === "gave-up" || review === "close") return "quit";
	return status === "ready-for-review" || status === "waits-for-gate" ? "wait" : "none";
}

/** The job cards of a night: one per id, and the .job.json file wins. */
export function readCards(nightDir: string): JobFile[] {
	const dir = join(nightDir, "jobs");
	if (!existsSync(dir)) return [];
	const byId = new Map<string, JobFile>();
	for (const file of readdirSync(dir).sort((a, b) => a.localeCompare(b))) {
		if (!file.endsWith(".json") || file.includes(".tirion.")) continue;
		const job = readJson(join(dir, file)) as Partial<JobFile> | undefined;
		if (typeof job?.id !== "string" || typeof job.status !== "string") continue;
		if (!byId.has(job.id) || file.endsWith(".job.json")) byId.set(job.id, job as JobFile);
	}
	return [...byId.values()];
}

function stagesOf(job: JobFile, lines: Line[], kind: Kind): { at: Record<string, string>; stop: number } {
	const at: Record<string, string> = {};
	let reached = Math.max(0, ...(Array.isArray(job.steps) ? job.steps : []).map((step) => STEP_STAGE[step] ?? 0));
	for (const line of lines) {
		const stage = line.who === "Jobs" && line.text.startsWith("step ") ? STEP_STAGE[line.text.slice(5)] : undefined;
		if (stage === undefined) continue;
		at[String(stage)] = clock(line.stamp);
		reached = Math.max(reached, stage);
	}
	if (kind === "merged") return { at, stop: 7 };
	if (kind === "wait") return { at, stop: 6 };
	return { at, stop: kind === "quit" ? Math.max(1, reached) : 1 };
}

/** The last thing that happened to a job in the night: the merge for a merged one, else the crew's own last line. */
function lastLine(lines: Line[], kind: Kind): Line | undefined {
	const merge = lines.filter((line) => (line.who === "Reviewer" && line.text.includes("): merge")) || (line.who === "Checker" && line.text.startsWith("merged")));
	const own = lines.filter((line) => line.who !== "Reviewer" && line.who !== "Lead");
	return kind === "merged" ? (merge.at(-1) ?? lines.at(-1)) : (own.at(-1) ?? lines.at(-1));
}

function undoOf(audit: MergeAudit | undefined): string | undefined {
	if (!audit || !(audit.needsRevert || audit.markedBy === "person")) return undefined;
	return `This merge should be undone: ${findingOf(audit)} (found by ${audit.markedBy === "person" ? "a person" : "the Auditor"})`;
}

function riskTone(score: number): string {
	if (score >= 75) return "quit";
	return score >= 50 ? "wait" : "merged";
}

/** The numbers of a job, each with its colour. */
function tilesOf(job: JobFile, kind: Kind, reason: string, minutes: number, audit?: MergeAudit): Tile[] {
	const rounds = Array.isArray(job.rounds) ? job.rounds.length : 0;
	const tests = Array.isArray(job.testResults) ? job.testResults : [];
	const passed = tests.filter((run) => run.passed === true).length;
	const files = Array.isArray(job.files) ? job.files.length : 0;
	const verdict = audit ? (VERDICTS[audit.verdict] ?? [audit.verdict, ""]) : undefined;
	const tiles: Tile[] = [];
	if (kind === "quit") tiles.push([shortReason(reason), "reason", "quit"]);
	tiles.push([rounds, plural(rounds, "Tirion round"), "acc"]);
	if (tests.length > 0) tiles.push([`${passed}/${tests.length}`, "test runs passed", passed === tests.length ? "merged" : "quit"]);
	if (minutes > 0) tiles.push([minutes, plural(minutes, "minute"), "acc"]);
	if (typeof job.riskScore === "number") tiles.push([job.riskScore, "risk / 100", riskTone(job.riskScore)]);
	if (files > 0) tiles.push([files, plural(files, "file"), "acc"]);
	if (verdict) tiles.push([verdict[0], "the Auditor's recheck", verdict[1]]);
	return tiles;
}

/** A log line as the page shows it. The Lead's line repeats the whole title of the job, so only its risk is kept. */
function shown(line: Line): LogLine {
	const risk = line.text.lastIndexOf(" (risk: ");
	const lead = `Picked the job${risk === -1 ? "" : line.text.slice(risk)}`;
	return [clock(line.stamp), line.who, line.who === "Lead" ? lead : tidy(line.who, line.text)];
}

/** One job as the page shows it. */
export function cardOf(job: JobFile, lines: Line[], review: string | undefined, audit?: MergeAudit): Card {
	const kind = kindOf(job.status, review);
	const { at, stop } = stagesOf(job, lines, kind);
	const last = lastLine(lines, kind);
	const first = lines.find((line) => line.who === "Jobs");
	if (kind === "merged" && last) at["6"] = clock(last.stamp);
	const reason = String(job.gaveUpReason ?? job.holdReason ?? "").replace("gave-up: ", "");
	const minutes = first && last && last.ms >= first.ms ? Math.max(1, Math.round((last.ms - first.ms) / MINUTE)) : 0;
	const files = Array.isArray(job.files) ? job.files : [];
	return {
		key: job.id, kind, time: last ? clock(last.stamp) : "", t: last?.ms ?? 0, title: shortTitle(String(job.kind ?? ""), String(job.title ?? job.id), files),
		pr: typeof job.prNumber === "number" ? job.prNumber : undefined, url: safeLink(job.prUrl), stop, at, rounds: Array.isArray(job.rounds) ? job.rounds.length : 0,
		tiles: tilesOf(job, kind, reason, minutes, audit), note: kind === "merged" ? "" : reason, undo: undoOf(audit), log: lines.map(shown), slot: -1,
	};
}

/** The first part of a SonarQube message, such as "Promises must be awaited": enough to name a group. */
function clause(message: string): string {
	const first = message.split(", ")[0] ?? message;
	return first.split(". ")[0] ?? first;
}

/** The issues left to a person, grouped by what SonarQube says: the most frequent first. */
export function peopleOf(list: unknown): Card[] {
	const groups = new Map<string, string[]>();
	for (const item of Array.isArray(list) ? (list as { message?: unknown; file?: unknown }[]) : []) {
		const message = String(item?.message ?? "").replace(" (review it in SonarQube)", "");
		groups.set(message, [...(groups.get(message) ?? []), String(item?.file ?? "")]);
	}
	return [...groups.entries()].sort((a, b) => b[1].length - a[1].length).map(([message, places], i): Card => {
		const files = [...new Set(places)].filter((file) => file !== "");
		const tiles: Tile[] = [[places.length, plural(places.length, "place"), "wait"], [files.length, plural(files.length, "file"), "acc"]];
		return { key: `issue-${i}`, kind: "issue", time: "", t: 0, title: clause(message), count: places.length, stop: 0, at: {}, rounds: 0, tiles, note: "SonarQube asks a person to look at this. NightTrace did not touch it.", files, log: [], slot: -1 };
	});
}

/** The time the night's Omega trace covers: two minutes earlier, for the checks before the first workflow, and a minute later. */
function windowOf(nightDir: string): [number, number] | undefined {
	const trace = readJson(join(nightDir, "trace.json"));
	const times = (Array.isArray(trace) ? (trace as { timestamp?: string }[]) : []).map((event) => Date.parse(event?.timestamp ?? "")).filter((t) => !Number.isNaN(t));
	return times.length === 0 ? undefined : [Math.min(...times) - 2 * MINUTE, Math.max(...times) + MINUTE];
}

/** The columns of the timeline: hours for a long night, minutes for a short one. */
export function columns(start: number, end: number): { first: number; step: number; labels: string[] } {
	const span = end - start;
	const minutes = [[90, 60], [45, 15], [12, 5]].find(([over]) => span > (over ?? 0) * MINUTE)?.[1] ?? 1;
	const step = minutes * MINUTE;
	const first = Math.floor(start / step) * step;
	const labels: string[] = [];
	for (let at = first; labels.length === 0 || at < end - step / 20; at += step) labels.push(new Date(at).toISOString().slice(11, 16));
	return { first, step, labels: labels.slice(0, 24) };
}

function runTime(ms: number): string {
	return ms >= 60 * MINUTE ? `${(ms / (60 * MINUTE)).toFixed(1)} h` : `${Math.round(ms / MINUTE)} min`;
}

function mapLines(nightDir: string): string[] {
	const map = readMap(nightDir);
	if (!map) return [];
	return [
		`${map.name || "The project"} is written in ${map.language}${map.node ? ` and supports Node ${map.node}` : ""}. Its tests run with ${map.testTool}.`,
		`It has ${map.codeFiles} code files and ${map.testFiles} test files. NightTrace may change ${map.mayChange} of them.`,
		...map.folders.slice(0, 8).map((folder) => `${folder.name}: ${folder.code} code, ${folder.tests} tests, may change ${folder.mayChange}`),
		"Made by code before the night, from package.json and the files git tracks. Not by a model.",
	];
}

function groupByJob(lines: Line[]): Map<string, Line[]> {
	const byJob = new Map<string, Line[]>();
	for (const line of lines) {
		const about = jobOf(line);
		if (about) byJob.set(about.id, [...(byJob.get(about.id) ?? []), { ...line, text: about.text }]);
	}
	return byJob;
}

/** Pull requests of an earlier night that the Reviewer merged in this one: they have no job card here. */
function olderMerges(reviews: Record<string, string>, known: Card[], lines: Line[], repo: string, auditOf: (pr: number) => MergeAudit | undefined): Card[] {
	const cards: Card[] = [];
	for (const [number, decision] of Object.entries(reviews)) {
		const pr = Number(number);
		if (decision !== "merge" || known.some((card) => card.pr === pr)) continue;
		const said = lines.filter((line) => line.who === "Reviewer" && line.text.startsWith(`PR #${pr} (`));
		const card = cardOf({ id: `pr-${pr}`, status: "merged", title: "A pull request of an earlier night", prNumber: pr, prUrl: `https://github.com/${repo}/pull/${pr}` }, said, "merge", auditOf(pr));
		cards.push({ ...card, tiles: card.tiles.slice(1) });
	}
	return cards;
}

interface Grid {
	labels: string[];
	slotOf: (ms: number) => number;
}

function gridOf(lines: Line[]): Grid {
	const first = lines[0];
	const last = lines.at(-1);
	if (!first || !last) return { labels: [], slotOf: () => -1 };
	const shift = wall(first.stamp) - first.ms;
	const grid = columns(wall(first.stamp), wall(last.stamp));
	return { labels: grid.labels, slotOf: (ms) => Math.min(grid.labels.length - 1, Math.max(0, Math.floor((ms + shift - grid.first) / grid.step))) };
}

/** The day, the hours and the length of the night, from its first and last log line. */
function spanOf(lines: Line[]): { day: string; span: string; runTime: string } {
	const first = lines[0];
	const last = lines.at(-1);
	if (!first || !last) return { day: "", span: "", runTime: "-" };
	const day = dayOf(first.stamp);
	const end = dayOf(last.stamp);
	const span = day === end ? `${day}, ${clock(first.stamp)} to ${clock(last.stamp)}` : `${day} ${clock(first.stamp)} to ${end} ${clock(last.stamp)}`;
	return { day, span, runTime: runTime(last.ms - first.ms) };
}

/** The kills in the watch log, and how many seconds each start after a kill took. */
function killsOf(runsDir: string, night: string): { kills: number[]; waits: number[] } {
	const path = join(runsDir, `${night}-watch.log`);
	if (!existsSync(path)) return { kills: [], waits: [] };
	const watch = parseWatch(readFileSync(path, "utf8"));
	const waits: number[] = [];
	for (const kill of watch.kills) {
		const next = watch.starts.find((start) => start >= kill);
		if (next !== undefined) waits.push(Math.round((next - kill) / 1000));
	}
	return { kills: watch.kills, waits };
}

/** Everything the page shows about one night. "log" is the parsed runs/night-shift.log. */
export async function readNight(runsDir: string, night: string, log: Line[]): Promise<NightData> {
	const nightDir = join(runsDir, night);
	const span = windowOf(nightDir);
	const lines = span ? log.filter((line) => line.ms >= span[0] && line.ms <= span[1]).sort((a, b) => a.ms - b.ms) : [];
	const byJob = groupByJob(lines);
	const reviews = (readJson(join(nightDir, "reviews.json")) ?? {}) as Record<string, string>;
	const jobs = readCards(nightDir);
	const link = jobs.map((job) => safeLink(job.prUrl)).find((url) => url !== undefined) ?? "";
	const repo = link.split("/").slice(3, 5).join("/");
	const target = String((readJson(join(nightDir, "state.json")) as { target?: unknown } | undefined)?.target ?? "");
	const audits = readAudits(nightDir);
	const auditOf = (pr: number | undefined) => audits.find((audit) => audit.pr === pr && audit.repo === repo);
	const cards = jobs.map((job) => cardOf(job, byJob.get(job.id) ?? [], reviews[String(job.prNumber)], auditOf(job.prNumber)));
	cards.push(...olderMerges(reviews, cards, lines, repo, auditOf));
	cards.sort((a, b) => (a.t || Number.MAX_SAFE_INTEGER) - (b.t || Number.MAX_SAFE_INTEGER));
	const people = peopleOf(readJson(join(nightDir, "needs-person.json")));
	const grid = gridOf(lines);
	for (const card of cards) card.slot = card.t > 0 && card.kind !== "none" ? grid.slotOf(card.t) : -1;
	const { kills, waits } = killsOf(runsDir, night);
	const count = (kind: Kind) => cards.filter((card) => card.kind === kind).length;
	const cells = (kind: Kind) => grid.labels.map((_, slot) => cards.filter((card) => card.kind === kind && card.slot === slot).length);
	const rows = [
		{ name: "Merged", kind: "merged", cells: cells("merged") },
		{ name: "Person", kind: "wait", cells: cells("wait") },
		{ name: "Given up", kind: "quit", cells: cells("quit") },
		{ name: "Crashes", kind: "crash", cells: grid.labels.map((_, slot) => kills.filter((kill) => grid.slotOf(kill) === slot).length) },
	];
	const checks = await verifyNight(runsDir, night);
	const times = spanOf(lines);
	const totals: Totals = {
		jobs: jobs.length, merged: count("merged"), person: count("wait") + people.reduce((sum, group) => sum + (group.count ?? 0), 0), quit: count("quit"),
		runTime: times.runTime, kills: kills.length, recovery: waits.length > 0 ? `${Math.max(...waits)} s` : "-",
		passed: checks.filter((check) => check.result === "PASS").length, checked: checks.filter((check) => check.result !== "SKIP").length,
	};
	return {
		id: night, label: /^night[0-9]/.test(night) ? `Night ${night.slice(5)}` : night, repo, project: repo.split("/")[1] ?? basename(target),
		day: times.day, span: times.span, cards, people, hours: grid.labels, rows,
		proof: checks.map((check): [string, string, string] => [check.result, check.name.charAt(0).toUpperCase() + check.name.slice(1), check.detail]),
		map: mapLines(nightDir), sealed: hasSeal(nightDir), totals,
	};
}
