/**
 * A seal on a published night: runs/<night>/SHA256SUMS holds the SHA-256 sum of every file of the night.
 *
 * "npm run seal -- <night>" writes it when a night is published. From then on "npm run verify" reads every file
 * again and fails when one was changed, removed or added. The file has the format of the sha256sum tool, so it can
 * also be checked without NightTrace: cd runs/<night> && sha256sum -c SHA256SUMS
 *
 * What it proves, and what it does not: the seal lies in the same repository as the files. It shows that the run
 * files are the ones that were sealed; when they were sealed is in git's history of the seal file. It is no proof
 * against someone who rewrites both.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { filesUnder } from "./redact.js";
import type { Check } from "./verify.js";

export const SEAL_FILE = "SHA256SUMS";
const NL = String.fromCharCode(10);
/** Between a sum and its path, as sha256sum writes it. */
const GAP = "  ";

/** One line for every file of the night but the seal itself: the sum, two spaces, the path. Sorted by path. */
export function sealLines(nightDir: string): string[] {
	return filesUnder(nightDir)
		.filter((file) => file !== SEAL_FILE)
		.map((file) => `${createHash("sha256").update(readFileSync(join(nightDir, file))).digest("hex")}${GAP}${file}`);
}

/** The sums by path, from seal lines. */
function sums(lines: string[]): Map<string, string> {
	const found = new Map<string, string>();
	for (const line of lines) {
		const at = line.indexOf(GAP);
		if (at > 0) found.set(line.slice(at + GAP.length).trim(), line.slice(0, at));
	}
	return found;
}

/** Writes the seal of a night. Returns how many files it covers. */
export function sealNight(nightDir: string): number {
	const lines = sealLines(nightDir);
	writeFileSync(join(nightDir, SEAL_FILE), lines.join(NL) + NL);
	return lines.length;
}

export function hasSeal(nightDir: string): boolean {
	return existsSync(join(nightDir, SEAL_FILE));
}

/** The check "Run files unchanged since the seal" of npm run verify. */
export function checkSeal(night: string, nightDir: string): Check {
	const name = "Run files unchanged since the seal";
	const sealed = sums(readFileSync(join(nightDir, SEAL_FILE), "utf8").split(NL));
	const now = sums(sealLines(nightDir));
	const problems = [
		...[...sealed].filter(([file, sum]) => now.has(file) && now.get(file) !== sum).map(([file]) => `${file} was changed`),
		...[...sealed.keys()].filter((file) => !now.has(file)).map((file) => `${file} is gone`),
		...[...now.keys()].filter((file) => !sealed.has(file)).map((file) => `${file} was added`),
	];
	const detail = problems.length === 0
		? `${sealed.size} file(s) match their SHA-256 sums in ${SEAL_FILE}`
		: `${problems.length} file(s) differ from ${SEAL_FILE}: ${problems.slice(0, 5).join(", ")}${problems.length > 5 ? ` and ${problems.length - 5} more` : ""}`;
	return { night, name, result: problems.length === 0 && sealed.size > 0 ? "PASS" : "FAIL", detail };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const night = process.argv[2] ?? "";
	// The night's folder must lie inside the runs folder, whatever the argument says
	const base = resolve(process.env.NIGHTTRACE_RUNS_DIR || "runs");
	const nightDir = resolve(base, basename(night));
	if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(night) || !nightDir.startsWith(base + sep) || !existsSync(nightDir)) {
		console.error("Usage: npm run seal -- <night>   (a folder in runs/)");
		process.exitCode = 1;
	} else {
		console.log(`sealed ${sealNight(nightDir)} file(s) in ${join(nightDir, SEAL_FILE)}`);
	}
}
