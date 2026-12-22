/**
 * The site: static pages about the published nights, written by "npm run site" into docs/.
 *
 * Every number and every line on a page is read from the saved run files of a night (runs/<night>/), from the
 * night's lines in runs/night-shift.log, or is a result of "npm run verify" on them (src/site-data.ts). No model
 * writes a word of it, there is no server, and a page shows nothing live: it is a picture of what the run files say
 * on the day it was made.
 *
 * Pages:
 *   - <night>.html: the night on one screen (src/site-page.ts). Its totals, every job with the path it took through
 *     the crew, its numbers and its log lines, a timeline, the proof checks, and the table of all nights.
 *   - index.html: the page of the newest night.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseLog, readNight, type NightData } from "./site-data.js";
import { emptyPage, page } from "./site-page.js";
import { findNights } from "./verify.js";

const NIGHT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const LOG_FILE = "night-shift.log";

/** A pull request that was merged in a later night gets the title its own night gave it. */
function nameOlder(night: NightData, earlier: NightData[]): void {
	const known = earlier.filter((other) => other.repo === night.repo).flatMap((other) => other.cards).filter((card) => !card.key.startsWith("pr-"));
	for (const card of night.cards.filter((one) => one.key.startsWith("pr-"))) {
		card.title = known.find((own) => own.pr === card.pr)?.title ?? card.title;
	}
}

/** The facts of every published night, the oldest first. */
export async function readNights(runsDir: string): Promise<NightData[]> {
	const logPath = join(runsDir, LOG_FILE);
	const log = parseLog(existsSync(logPath) ? readFileSync(logPath, "utf8") : "");
	const nights: NightData[] = [];
	for (const name of findNights(runsDir).filter((night) => NIGHT_NAME.test(night))) {
		const night = await readNight(runsDir, name, log);
		nameOlder(night, nights);
		nights.push(night);
	}
	return nights;
}

/** Writes the site. Returns the files it wrote, as names inside the folder. */
export async function writeSite(runsDir: string, outDir: string): Promise<string[]> {
	const nights = await readNights(runsDir);
	const newest = nights.at(-1);
	mkdirSync(outDir, { recursive: true });
	const files = new Map<string, string>([["index.html", newest ? page(newest, nights) : emptyPage()], ...nights.map((night): [string, string] => [`${night.id}.html`, page(night, nights)])]);
	for (const [name, text] of files) writeFileSync(join(outDir, name), text);
	return [...files.keys()];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const outDir = resolve("docs");
	const files = await writeSite(resolve(process.env.NIGHTTRACE_RUNS_DIR || "runs"), outDir);
	console.log(`wrote ${files.length} page(s) to ${outDir}: ${files.join(", ")}`);
}
