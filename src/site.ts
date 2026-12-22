/**
 * The site: static pages about the published nights, written by "npm run site" into docs/.
 *
 * Every number and every line on a page is read from the saved run files of a night (runs/<night>/) or is a result
 * of "npm run verify" on them. No model writes a word of it, there is no server, and a page shows nothing live:
 * it is a picture of what the run files say on the day it was made.
 *
 * Pages:
 *   - index.html: all nights side by side, and the totals
 *   - <night>.html: the path of the work through the crew, the night as a four-panel strip, what the crew knew before the night (the repo map), every job
 *     with its result and its pull request, and the proof (the checks of npm run verify)
 *
 * Text from a run file can come from outside (a SonarQube message, a test name). It is always escaped, and only a
 * link to github.com is made a link.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { readMap, type RepoMap } from "./repo-map.js";
import { hasSeal } from "./seal.js";
import { findNights, verifyNight, type Check } from "./verify.js";

const NL = String.fromCharCode(10);
const PROJECT = "https://github.com/vitatAkhil/nighttrace";
const NIGHT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export type Outcome = "merged" | "waiting" | "closed" | "gave up" | "already fixed" | "other";

export interface SiteJob {
	id: string;
	kind: string;
	title: string;
	outcome: Outcome;
	prUrl?: string;
	prNumber?: number;
	/** Why the job gave up or was held for a person. */
	reason: string;
	/** How many times Tirion was asked. */
	rounds: number;
}

export interface NightView {
	night: string;
	/** owner/name of the fork, from the pull request links; "" when the night opened none. */
	repo: string;
	jobs: SiteJob[];
	checks: Check[];
	map?: RepoMap;
	sealed: boolean;
}

/** Text made safe for a page. */
export function esc(text: unknown): string {
	return String(text ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

/** A link is shown as a link only when it goes to github.com. */
export function safeLink(url: unknown): string | undefined {
	const text = String(url ?? "");
	return text.startsWith("https://github.com/") && !text.includes('"') && !text.includes("<") && !text.includes(" ") ? text : undefined;
}

/** What became of a job: its own status, and the Reviewer's decision on its pull request (reviews.json). */
export function outcomeOf(status: string, review: string | undefined): Outcome {
	if (status === "merged" || review === "merge") return "merged";
	if (review === "close") return "closed";
	if (status === "ready-for-review" || status === "waits-for-gate") return "waiting";
	if (status === "gave-up") return "gave up";
	if (status === "already-fixed") return "already fixed";
	return "other";
}

function readJson(path: string): unknown {
	try {
		return JSON.parse(readFileSync(path, "utf8"));
	} catch {
		return undefined;
	}
}

/** The jobs of a night: one per id, and the .job.json file wins. */
export function readJobs(nightDir: string): SiteJob[] {
	const dir = join(nightDir, "jobs");
	if (!existsSync(dir)) return [];
	const reviews = (readJson(join(nightDir, "reviews.json")) ?? {}) as Record<string, string>;
	const byId = new Map<string, SiteJob>();
	for (const file of readdirSync(dir).sort((a, b) => a.localeCompare(b))) {
		if (!file.endsWith(".json") || file.includes(".tirion.")) continue;
		const job = readJson(join(dir, file)) as { id?: unknown; kind?: unknown; title?: unknown; status?: unknown; prUrl?: unknown; prNumber?: unknown; gaveUpReason?: unknown; holdReason?: unknown; rounds?: unknown } | undefined;
		if (typeof job?.id !== "string" || typeof job.status !== "string") continue;
		if (byId.has(job.id) && !file.endsWith(".job.json")) continue;
		const prNumber = typeof job.prNumber === "number" ? job.prNumber : undefined;
		byId.set(job.id, {
			id: job.id,
			kind: String(job.kind ?? ""),
			title: String(job.title ?? job.id),
			outcome: outcomeOf(job.status, prNumber === undefined ? undefined : reviews[String(prNumber)]),
			prUrl: safeLink(job.prUrl),
			prNumber,
			reason: String(job.gaveUpReason ?? job.holdReason ?? ""),
			rounds: Array.isArray(job.rounds) ? job.rounds.length : 0,
		});
	}
	return [...byId.values()];
}

/** Everything the pages show about one night. */
export async function readNight(runsDir: string, night: string): Promise<NightView> {
	const nightDir = join(runsDir, night);
	const jobs = readJobs(nightDir);
	const link = jobs.map((job) => job.prUrl).find((url) => url !== undefined) ?? "";
	const repo = link.split("/").slice(3, 5).join("/");
	return { night, repo, jobs, checks: await verifyNight(runsDir, night), map: readMap(nightDir), sealed: hasSeal(nightDir) };
}

export function count(view: NightView, outcome: Outcome): number {
	return view.jobs.filter((job) => job.outcome === outcome).length;
}

const STYLE = [
	"*{box-sizing:border-box}",
	"html,body{margin:0;min-height:100%;background:#131313;color:#bfbfbf;font:16px/1.45 'Open Sans','Segoe UI',Roboto,Helvetica,Arial,sans-serif}",
	"a{color:#15cbc0;text-decoration:none}a:hover{color:#5fe0d7}",
	".top{display:flex;align-items:center;gap:16px;height:56px;padding:0 20px;background:#1a1a1a;border-bottom:1px solid #404040;position:sticky;top:0;z-index:5}",
	".brand{font:700 22px 'Archivo','Open Sans','Segoe UI',sans-serif;color:#fff;letter-spacing:.01em}.brand i{font-style:normal;color:#15cbc0}",
	".role{color:#bfbfbf;font-weight:600;padding-left:16px;border-left:1px solid #404040}",
	".fill{flex:1}",
	".chip{display:inline-flex;align-items:center;gap:8px;padding:4px 10px;border:1px solid #4f4f4f;background:#262626;color:#d9d9d9;font-size:13px;font-weight:700;text-transform:uppercase;letter-spacing:.04em}",
	".dot{width:8px;height:8px;border-radius:50%;background:#3fd07a}",
	".shell{display:grid;grid-template-columns:300px minmax(0,1fr);gap:12px;padding:12px;align-items:start}",
	".main{display:grid;grid-template-columns:repeat(12,minmax(0,1fr));gap:12px}",
	".panel{background:#262626;border:1px solid #404040;min-width:0}",
	".panel>header{display:flex;align-items:center;gap:10px;min-height:44px;padding:8px 14px;background:#2e2e2e;border-bottom:1px solid #404040}",
	".panel>header:before{content:'';width:10px;height:10px;background:#00a897;flex:none}",
	".panel h2{margin:0;font-size:16px;font-weight:700;color:#fff}",
	".panel>header span{margin-left:auto;font-size:13px;font-weight:700;color:#8c8c8c;text-transform:uppercase;letter-spacing:.04em}",
	".in{padding:14px}.w12{grid-column:span 12}.w8{grid-column:span 8}.w7{grid-column:span 7}.w5{grid-column:span 5}.w4{grid-column:span 4}",
	"h1{margin:0 0 8px;font:700 30px/1.2 'Archivo','Open Sans','Segoe UI',sans-serif;color:#fff}",
	".muted{color:#8c8c8c}.small{font-size:14px}",
	".night{display:block;padding:12px 14px;border-bottom:1px solid #404040;border-left:4px solid transparent;color:#bfbfbf}",
	".night:hover{background:#2e2e2e;color:#bfbfbf}.night.on{background:#1a1a1a;border-left-color:#00a897}",
	".night b{display:block;color:#fff;font-size:16px}.night em{display:block;font-style:normal;font-size:13px;color:#8c8c8c;margin:2px 0 8px}",
	".tabs{display:flex;border-bottom:1px solid #404040}.tabs a{flex:1;text-align:center;padding:10px;font-weight:700;font-size:14px;color:#bfbfbf}.tabs a.on{background:#00a897;color:#fff}",
	".tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px}",
	".tile{background:#1a1a1a;border:1px solid #404040;padding:14px 16px;font-size:14px;font-weight:600}",
	".tile b{display:block;font:700 30px 'Archivo','Open Sans','Segoe UI',sans-serif;color:#fff}",
	"table{width:100%;border-collapse:collapse}td{padding:10px;border-bottom:1px solid #363636;vertical-align:top}",
	"th{text-align:left;padding:11px 10px;background:#4f4f4f;color:#fff;font-size:13px;font-weight:700;text-transform:uppercase;letter-spacing:.03em}",
	"tr:hover td{background:#2e2e2e}",
	".tag{display:inline-block;padding:2px 8px;font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.03em;white-space:nowrap;border:1px solid currentColor}",
	".good{color:#3fd07a}.warn{color:#ff8e00}.bad{color:#ff5c5c}",
	".kv{display:grid;grid-template-columns:150px minmax(0,1fr);gap:8px 12px;margin:0}.kv dt{color:#8c8c8c;font-weight:600}.kv dd{margin:0;color:#f2f2f2;font-weight:600}",
	".steps{display:flex;padding:18px 14px 14px}.step{flex:1;position:relative;text-align:center;font-size:14px;font-weight:600}",
	".step:before{content:'';position:absolute;top:13px;left:-50%;width:100%;height:2px;background:#00a897}.step:first-child:before{display:none}",
	".step i{position:relative;z-index:1;display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border-radius:50%;background:#00a897;color:#fff;font-style:normal;font-weight:700;font-size:13px}",
	".step b{display:block;margin-top:6px;color:#fff}.step u{display:block;text-decoration:none;color:#15cbc0;font:700 20px 'Archivo','Open Sans',sans-serif}",
	"svg{width:100%;height:auto;display:block}",
	".foot{grid-column:span 12;font-size:13px;color:#8c8c8c;padding:4px 2px 12px}",
	"::-webkit-scrollbar{width:6px;height:6px}::-webkit-scrollbar-thumb{background:#5a5a5a;border-radius:3px}",
	"@media (max-width:1000px){.shell{grid-template-columns:minmax(0,1fr)}.w8,.w7,.w5,.w4{grid-column:span 12}.role,.chip{display:none}}",
].join("");

function chips(view: NightView): string {
	return `<span class="tag good">${count(view, "merged")} merged</span> <span class="tag warn">${count(view, "waiting")} waiting</span> <span class="tag bad">${count(view, "gave up")} gave up</span>`;
}

function panel(width: string, title: string, note: string, body: string): string {
	return `<section class="panel ${width}"><header><h2>${esc(title)}</h2>${note ? `<span>${esc(note)}</span>` : ""}</header>${body}</section>`;
}

/** A whole page: the top bar, the list of nights on the left, and the panels. */
export function page(title: string, body: string, views: NightView[] = [], current = ""): string {
	const nights = views.map((view) => `<a class="night${view.night === current ? " on" : ""}" href="${esc(view.night)}.html"><b>${esc(view.night)}</b><em>${esc(view.repo || "a fork")} &middot; ${view.jobs.length} jobs</em>${chips(view)}</a>`).join("");
	return [
		"<!DOCTYPE html>",
		'<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
		`<title>${esc(title)}</title><style>${STYLE}</style></head>`,
		'<body><div class="top"><a class="brand" href="index.html">Night <i>Trace</i></a><span class="role">Night console</span><span class="fill"></span>',
		`<span class="chip"><span class="dot"></span>Read from run files &middot; not live</span><a href="${PROJECT}">GitHub</a></div>`,
		`<div class="shell"><aside class="panel"><header><h2>Nights</h2><span>${views.length}</span></header><div class="tabs"><a class="${current ? "" : "on"}" href="index.html">All nights</a></div>${nights}</aside>`,
		`<main class="main">${body}`,
		`<p class="foot">Made by <code>npm run site</code> from the saved run files in <a href="${PROJECT}/tree/main/runs">runs/</a>. Nothing on this page is live, and no model wrote it.</p>`,
		"</main></div></body></html>",
		"",
	].join(NL);
}

function tile(value: number | string, label: string, tone = ""): string {
	return `<div class="tile"><b class="${tone}">${esc(value)}</b>${esc(label)}</div>`;
}

const TONES: Record<Outcome, string> = { merged: "good", waiting: "warn", closed: "muted", "gave up": "bad", "already fixed": "muted", other: "muted" };

/** How many checks of npm run verify passed, as "12 of 12". Skipped checks had nothing to check and are left out. */
export function proofText(checks: Check[]): string {
	const judged = checks.filter((check) => check.result !== "SKIP");
	return `${judged.filter((check) => check.result === "PASS").length} of ${judged.length}`;
}

/** The night as four panels, drawn from its numbers. */
export function strip(view: NightView): string {
	const kills = view.checks.find((check) => check.name === "pull the plug");
	const panels: [string, string, string, string][] = [
		["#c9a1ff", String(view.jobs.length), "jobs picked", "The Scout reads SonarQube and npm. The Lead picks the work."],
		["#15cbc0", String(view.jobs.filter((job) => job.prNumber !== undefined).length), "pull requests", "Tirion fixes. The tests run three times. The Checker pushes."],
		["#ff8e00", kills?.result === "PASS" ? "killed" : "no kill", kills?.result === "PASS" ? "and it carried on" : "in this night", kills?.result === "PASS" ? "The plug was pulled. The night started again where it was." : "Nobody pulled the plug in this night."],
		["#3fd07a", String(count(view, "merged")), "merged", `${count(view, "waiting")} left for a person, ${count(view, "gave up")} given up with a reason.`],
	];
	const drawn = panels.map(([colour, big, label, caption], i) => {
		const x = 4 + i * 249;
		const lines: string[] = [];
		for (const word of caption.split(" ")) {
			if (lines.length > 0 && `${lines.at(-1)} ${word}`.length <= 30) lines[lines.length - 1] = `${lines.at(-1)} ${word}`;
			else lines.push(word);
		}
		return [
			`<rect x="${x}" y="4" width="243" height="200" fill="#1a1a1a" stroke="#404040"/>`,
			`<rect x="${x}" y="4" width="243" height="5" fill="${colour}"/>`,
			`<text x="${x + 18}" y="42" fill="#8c8c8c" font-size="12" font-weight="700">${i + 1} OF 4</text>`,
			`<text x="${x + 18}" y="94" fill="${colour}" font-size="42" font-weight="700">${esc(big)}</text>`,
			`<text x="${x + 18}" y="118" fill="#ffffff" font-size="15" font-weight="700">${esc(label)}</text>`,
			...lines.slice(0, 4).map((line, n) => `<text x="${x + 18}" y="${144 + n * 16}" fill="#bfbfbf" font-size="12">${esc(line)}</text>`),
		].join("");
	});
	return `<svg viewBox="0 0 1000 208" role="img" aria-label="The night in four panels" font-family="'Open Sans','Segoe UI',Roboto,Helvetica,Arial,sans-serif">${drawn.join("")}</svg>`;
}

/** The path of the work through the crew, with this night's number at each step. */
export function steps(view: NightView): string {
	const rounds = view.jobs.reduce((sum, job) => sum + job.rounds, 0);
	const list: [string, number, string][] = [
		["Scout and Lead", view.jobs.length, "jobs picked"],
		["Fixer", rounds, "Tirion rounds"],
		["Checker", view.jobs.filter((job) => job.prNumber !== undefined).length, "pull requests"],
		["Gate and Reviewer", count(view, "merged"), "merged"],
		["Morning brief", count(view, "waiting"), "left for a person"],
	];
	return `<div class="steps">${list.map(([name, value, label], i) => `<div class="step"><i>${i + 1}</i><b>${name}</b><u>${value}</u>${label}</div>`).join("")}</div>`;
}

function mapPanel(map: RepoMap | undefined): string {
	const title = "What the crew knew before the night";
	if (!map) return panel("w5", title, "repo map", '<div class="in muted">This night was run before NightTrace made a repo map, so none was saved.</div>');
	const rows = map.folders.slice(0, 8).map((folder) => `<tr><td>${esc(folder.name)}</td><td>${folder.code}</td><td>${folder.tests}</td><td>${folder.mayChange}</td></tr>`).join("");
	return panel("w5", title, "repo map", [
		`<div class="in">${esc(map.name || "The project")} is written in ${esc(map.language)}${map.node ? ` and supports Node ${esc(map.node)}` : ""}. Its tests run with ${esc(map.testTool)}. It has ${map.codeFiles} code files and ${map.testFiles} test files; NightTrace may change ${map.mayChange} of them.</div>`,
		`<table><tr><th>Folder</th><th>Code files</th><th>Test files</th><th>May change</th></tr>${rows}</table>`,
		'<div class="in muted small">Made by code from package.json and the files git tracks, not by a model.</div>',
	].join(""));
}

function jobRows(jobs: SiteJob[]): string {
	const order: Outcome[] = ["merged", "waiting", "closed", "gave up", "already fixed", "other"];
	return [...jobs]
		.sort((a, b) => order.indexOf(a.outcome) - order.indexOf(b.outcome) || a.id.localeCompare(b.id))
		.map((job) => {
			const pr = job.prUrl ? `<a href="${esc(job.prUrl)}">#${job.prNumber ?? ""}</a>` : "";
			return `<tr><td><span class="tag ${TONES[job.outcome]}">${esc(job.outcome)}</span></td><td>${esc(job.title)}${job.reason ? `<div class="muted small">${esc(job.reason)}</div>` : ""}</td><td>${pr}</td><td>${job.rounds}</td></tr>`;
		})
		.join("");
}

function checkRows(checks: Check[]): string {
	const tones = { PASS: "good", FAIL: "bad", SKIP: "muted" };
	return checks.map((check) => `<tr><td><span class="tag ${tones[check.result]}">${check.result}</span></td><td>${esc(check.name)}<div class="muted small">${esc(check.detail)}</div></td></tr>`).join("");
}

/** The page of one night. */
export function nightPage(view: NightView, views: NightView[] = [view]): string {
	const repoLink = view.repo ? `<a href="https://github.com/${esc(view.repo)}/pulls?q=is%3Apr">${esc(view.repo)}</a>` : "a fork";
	const facts = `<dl class="kv in"><dt>Repository</dt><dd>${repoLink}</dd><dt>Jobs</dt><dd>${view.jobs.length}</dd><dt>Result</dt><dd>${chips(view)}</dd><dt>Checks</dt><dd>${proofText(view.checks)} passed</dd><dt>Run files</dt><dd>${view.sealed ? "Its run files are sealed with SHA-256 sums." : "Its run files are not sealed."} <a href="${PROJECT}/tree/main/runs/${esc(view.night)}">Open them</a></dd></dl>`;
	return page(`NightTrace: ${view.night}`, [
		panel("w12", `Night ${view.night}`, "the path of the work", steps(view)),
		panel("w7", "The night in four panels", "drawn from its numbers", `<div class="in">${strip(view)}</div>`),
		panel("w5", "Night info", "", facts),
		panel("w7", "Every job of the night", `${view.jobs.length} jobs`, `<table><tr><th>Result</th><th>Job</th><th>Pull request</th><th>Tirion rounds</th></tr>${jobRows(view.jobs)}</table>`),
		mapPanel(view.map),
		panel("w12", `Proof: ${proofText(view.checks)} checks passed`, "npm run verify", `<div class="in muted small">The checks of <code>npm run verify</code>, run on this night's files when this page was made. Run it yourself: it needs no keys.</div><table><tr><th>Result</th><th>Check and what it found</th></tr>${checkRows(view.checks)}</table>`),
	].join(NL), views, view.night);
}

/** The front page: all nights side by side. */
export function indexPage(views: NightView[]): string {
	const total = (outcome: Outcome) => views.reduce((sum, view) => sum + count(view, outcome), 0);
	const failed = views.flatMap((view) => view.checks).filter((check) => check.result === "FAIL").length;
	const rows = views.map((view) => `<tr><td><a href="${esc(view.night)}.html">${esc(view.night)}</a></td><td>${esc(view.repo || "a fork")}</td><td>${view.jobs.length}</td><td class="good">${count(view, "merged")}</td><td class="warn">${count(view, "waiting")}</td><td class="bad">${count(view, "gave up")}</td><td>${proofText(view.checks)}</td><td>${view.sealed ? "sealed" : ""}</td></tr>`).join("");
	return page("NightTrace: the nights", [
		panel("w12", "NightTrace", "overview", '<div class="in"><h1>An autonomous engineering crew that maintains, verifies and improves real software repositories while you sleep.</h1>Six agents work a night shift on a fork of a real open-source project. Tirion fixes the code, Omega runs the agents and saves their progress, and SonarQube Cloud gates every merge. The model runs on our own machine.</div>'),
		`<section class="tiles w12">${tile(views.length, "nights published")}${tile(views.reduce((sum, view) => sum + view.jobs.length, 0), "jobs tried")}${tile(total("merged"), "merged", "good")}${tile(total("waiting"), "left for a person", "warn")}${tile(total("gave up"), "given up, with a reason", "bad")}${tile(failed, "failed checks", failed === 0 ? "good" : "bad")}</section>`,
		panel("w12", "The nights", `${views.length} published`, `<table><tr><th>Night</th><th>Repository</th><th>Jobs</th><th>Merged</th><th>For a person</th><th>Gave up</th><th>Checks passed</th><th>Seal</th></tr>${rows}</table>`),
		panel("w12", "Where this is going", "", '<div class="in">An autonomous engineering workforce that continuously understands, maintains, verifies and improves software repositories. Today a night starts when its owner starts it, and what the crew knows about a repository is the repo map on each night page.</div>'),
	].join(NL), views);
}

/** Writes the site. Returns the files it wrote, as names inside the folder. */
export async function writeSite(runsDir: string, outDir: string): Promise<string[]> {
	const views: NightView[] = [];
	for (const night of findNights(runsDir).filter((name) => NIGHT_NAME.test(name))) views.push(await readNight(runsDir, night));
	mkdirSync(outDir, { recursive: true });
	const files = new Map<string, string>([["index.html", indexPage(views)], ...views.map((view): [string, string] => [`${view.night}.html`, nightPage(view, views)])]);
	for (const [name, text] of files) writeFileSync(join(outDir, name), text);
	return [...files.keys()];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const outDir = resolve("docs");
	const files = await writeSite(resolve(process.env.NIGHTTRACE_RUNS_DIR || "runs"), outDir);
	console.log(`wrote ${files.length} page(s) to ${outDir}: ${files.join(", ")}`);
}
