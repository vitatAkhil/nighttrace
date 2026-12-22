/**
 * Which version a package update takes: the newest one that fits the project, and not one released in the last days.
 *
 * "npm outdated" names the newest version of a package. The newest version is often not one the project can take:
 * it needs a newer Node than the project supports, or another package in a version the project does not have.
 * Night 5 gave up three of its four jobs for exactly these reasons, after installing each one.
 *
 * So the Scout asks the registry about every version between the one in use and the newest one ("npm view"), and
 * takes the newest that fits:
 *   - its Node range allows the lowest Node the project supports
 *   - each package it needs beside it (a peer dependency) is in the project in a version it accepts
 *   - it was released at least NIGHT_RELEASE_AGE_DAYS days ago (3 by default)
 *
 * The wait is a safety rule, the same one Renovate's best-practices preset has: a release that was published by
 * mistake or by a stolen login is usually pulled back within days, and a night that nobody watches must not be the
 * first to install it. NIGHT_RELEASE_AGE_DAYS=0 turns the wait off.
 *
 * When no newer version fits, there is no job for that package, and the night log says why. When the registry does
 * not answer, the Scout keeps the newest version, as before: the install step and the guards stay in place.
 *
 * The check of a needed package compares major versions only. That is enough for "needs version 8, the project has
 * version 7"; npm still has the last word at install time.
 */
import { readFileSync } from "node:fs";
import { nodeTooNew } from "./agents/jobs.js";
import { appendLog } from "./log.js";
import { runRepoCommand } from "./run.js";
import { findNpm } from "./tools.js";

/** One version of a package, as the registry describes it. */
export interface Candidate {
	version: string;
	/** The Node range it runs on. */
	node?: string;
	/** The packages it needs beside it, with the range of each. */
	peers?: Record<string, string>;
	/** When it was released, in milliseconds. */
	published?: number;
}

/** What the project offers. */
export interface Project {
	/** The project's own Node range (engines.node). */
	node?: string;
	/** The version of a package in the project, or undefined when it is not there. */
	installed: (name: string) => string | undefined;
}

/** The version to take, or why there is none. "passedOver" names the newest version that did not fit, and why. */
export interface Fit {
	version?: string;
	passedOver?: string;
}

const DAY_MS = 86400000;
const DEFAULT_AGE_DAYS = 3;
const VIEW_TIMEOUT_MS = 60000;

/** How many days a release must be old. 3 unless NIGHT_RELEASE_AGE_DAYS says another number; 0 turns the wait off. */
export function releaseAgeDays(setting: string | undefined = process.env.NIGHT_RELEASE_AGE_DAYS): number {
	const days = Number.parseInt((setting ?? "").trim(), 10);
	return Number.isInteger(days) && days >= 0 ? days : DEFAULT_AGE_DAYS;
}

/** The three numbers of a plain version like "7.29.7". Undefined for a pre-release ("8.0.0-beta.1") or anything else. */
export function versionNumbers(version: string): [number, number, number] | undefined {
	const parts = version.trim().split(".");
	if (parts.length !== 3 || parts.some((part) => !/^[0-9]+$/.test(part))) return undefined;
	return [Number(parts[0]), Number(parts[1]), Number(parts[2])];
}

/** Below zero when a is older than b, above zero when it is newer. Versions that cannot be read count as oldest. */
export function compareVersions(a: string, b: string): number {
	const left = versionNumbers(a) ?? [-1, -1, -1];
	const right = versionNumbers(b) ?? [-1, -1, -1];
	return left[0] - right[0] || left[1] - right[1] || left[2] - right[2];
}

/** True when a version with this major number is accepted by a range like "^8.0.0", ">=6 <9" or "^7 || ^8". */
export function majorAccepted(range: string, major: number): boolean {
	return range.split("||").some((part) => {
		const text = part.trim();
		const found = /[0-9]+/.exec(text);
		if (!found || text.startsWith("<")) return true;
		const wanted = Number(found[0]);
		return text.startsWith(">") ? major >= wanted : major === wanted;
	});
}

/** Why the project cannot take this version, or undefined when it fits. */
export function whyNot(candidate: Candidate, project: Project, nowMs: number, ageDays: number): string | undefined {
	const tooNew = nodeTooNew(project.node, candidate.node);
	if (tooNew) return tooNew;
	for (const [name, range] of Object.entries(candidate.peers ?? {})) {
		const have = project.installed(name);
		const numbers = have ? versionNumbers(have) : undefined;
		if (have && numbers && !majorAccepted(range, numbers[0])) return `needs ${name} ${range}, but the project has ${name} ${have}`;
	}
	if (candidate.published !== undefined && ageDays > 0) {
		const age = Math.floor((nowMs - candidate.published) / DAY_MS);
		if (age < ageDays) return `was released ${age} day(s) ago, and NightTrace waits ${ageDays} days`;
	}
	return undefined;
}

/** The newest version above "current" that fits. Pre-releases are never taken. */
export function pickVersion(current: string, candidates: Candidate[], project: Project, nowMs: number, ageDays: number): Fit {
	const newer = candidates
		.filter((candidate) => versionNumbers(candidate.version) && (current === "" || compareVersions(candidate.version, current) > 0))
		.sort((a, b) => compareVersions(b.version, a.version));
	let passedOver: string | undefined;
	for (const candidate of newer) {
		const why = whyNot(candidate, project, nowMs, ageDays);
		if (!why) return { version: candidate.version, passedOver };
		passedOver ??= `${candidate.version} ${why}`;
	}
	return { passedOver };
}

/** The registry's answers as candidates. "versions" is the output of npm view with version, engines and peerDependencies. */
export function readCandidates(versions: string, times: string, latest: string): Candidate[] {
	const parsed: unknown = versions.trim() === "" ? [] : JSON.parse(versions);
	const published = (times.trim() === "" ? {} : JSON.parse(times)) as Record<string, string>;
	const list = (Array.isArray(parsed) ? parsed : [parsed]) as { version?: string; engines?: { node?: string }; peerDependencies?: Record<string, string> }[];
	return list
		.filter((entry) => typeof entry?.version === "string" && compareVersions(entry.version, latest) <= 0)
		.map((entry) => {
			const time = Date.parse(published[entry.version ?? ""] ?? "");
			return { version: entry.version ?? "", node: entry.engines?.node, peers: entry.peerDependencies, published: Number.isNaN(time) ? undefined : time };
		});
}

/** Reads a field of dir/package.json; undefined when the file or the field is not there. */
function packageField(dir: string, field: (pkg: { version?: unknown; engines?: { node?: unknown } }) => unknown): string | undefined {
	try {
		const value = field(JSON.parse(readFileSync(`${dir}/package.json`, "utf8")));
		return typeof value === "string" ? value : undefined;
	} catch {
		return undefined;
	}
}

/** The project in a folder: its Node range and the versions of the packages installed in it. */
export function projectIn(target: string): Project {
	return {
		node: packageField(target, (pkg) => pkg.engines?.node),
		installed: (name) => packageField(`${target}/node_modules/${name}`, (pkg) => pkg.version),
	};
}

/** Asks the registry: "npm view" with these arguments, as JSON. The night uses npm; a test passes its own. */
export type View = (args: string[]) => Promise<string>;

function npmView(target: string): View {
	return async (args) => (await runRepoCommand(findNpm() ?? "npm", ["view", ...args, "--json"], { cwd: target, timeout: VIEW_TIMEOUT_MS })).stdout;
}

const asked = new Map<string, Fit>();

/**
 * The version a package update in this project takes. Writes one line to the night log when it is not the newest one
 * or when there is none. The answer for a package is kept for the rest of the night.
 */
export async function fitVersion(target: string, name: string, current: string, latest: string, view: View = npmView(target), project: Project = projectIn(target), nowMs: number = Date.now()): Promise<Fit> {
	const key = [target, name, current, latest].join(" ");
	const known = asked.get(key);
	if (known) return known;
	// npm's "latest" tag can sit below the version in use (codecov: 3.8.3 in use, 3.8.2 tagged): an update never goes down
	if (versionNumbers(current) && versionNumbers(latest) && compareVersions(latest, current) < 0) {
		const none: Fit = { passedOver: `${latest} is older than ${current}, the version in use` };
		asked.set(key, none);
		await appendLog("Scout", `${name}: no newer version fits the project (${none.passedOver}), so there is no update job for it`);
		return none;
	}
	let fit: Fit;
	try {
		const range = current === "" ? `${name}@${latest}` : `${name}@>${current}`;
		const candidates = readCandidates(await view([range, "version", "engines", "peerDependencies"]), await view([name, "time"]), latest);
		// A registry that names no version at all did not really answer: keep the newest version, as before
		fit = candidates.length === 0 ? { version: latest } : pickVersion(current, candidates, project, nowMs, releaseAgeDays());
	} catch {
		fit = { version: latest };
	}
	asked.set(key, fit);
	if (!fit.version) await appendLog("Scout", `${name}: no newer version fits the project (${fit.passedOver ?? "none was found"}), so there is no update job for it`);
	else if (fit.version !== latest) await appendLog("Scout", `${name}: taking ${fit.version}, the newest version that fits (${fit.passedOver ?? `${latest} is not a plain release`})`);
	return fit;
}
