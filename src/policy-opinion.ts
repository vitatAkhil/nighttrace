/**
 * A second opinion on every changed file, from Tirion's own permission policy.
 *
 * NightTrace has its own rules for what a fix may touch (src/scope.ts and the guard step). Before a fix is pushed,
 * it also asks the policy Tirion itself works under: "tirion permissions check edit --target <file> --json".
 * Tirion answers without a model call. For most files the answer is "Allow". For a file that runs code later or
 * grants permissions (a workflow, a git hook, package.json, a login file) it is "Ask": Tirion would stop and ask a
 * person before it writes there.
 *
 * NightTrace takes that answer as a hold. The fix still becomes a pull request and SonarQube still judges it, and
 * NightTrace does not merge it: a person decides. So two sets of rules, written by different people, must both be
 * content before a fix merges with nobody awake.
 *
 * One answer is expected and is not a hold: in a package update, package.json and its lock file are the files the
 * job was asked to change, and the guard step checks that its "scripts" did not change. The answer is still kept.
 *
 * What Tirion said is kept in runs/<night>/policy/<job>.json. When Tirion is not there or an answer cannot be read,
 * the file is counted as not answered and the job goes on: NightTrace's own rules stay in place.
 * NIGHT_POLICY_OPINION=off leaves the second opinion out.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appendLog } from "./log.js";
import { runCommand, type RunResult } from "./run.js";
import { changedPaths } from "./secret-scan.js";
import { findGit, findTirion } from "./tools.js";
import type { Check } from "./verify.js";

/** The folder of a night that holds one policy record per job. */
export const POLICY_DIR = "policy";

/** In a package update these files are the ones the job was asked to change. */
export const UPDATE_FILES = ["package.json", "package-lock.json"];

/** Not more files than this are asked about in one job; the rest are counted as not answered. */
export const MAX_FILES = 60;

const CHECK_TIMEOUT_MS = 30000;
const LINE_BREAK = String.fromCharCode(10);

/** Runs a program in a folder. The night passes runCommand; a test passes its own. */
export type PolicyRun = (prog: string, args: string[], opts: { cwd: string; timeout: number }) => Promise<RunResult>;

/** A file Tirion's policy would not let through without a person. */
export interface PolicyAsk {
	path: string;
	decision: string;
	reason: string;
	/** True when the job was asked to change this file (a package update), so the answer is not a hold. */
	expected: boolean;
}

/** What is kept of the second opinion on one job. */
export interface PolicyRecord {
	files: number;
	allowed: number;
	notAnswered: number;
	asks: PolicyAsk[];
	/** The reason NightTrace does not merge this job itself, when there is one. */
	hold?: string;
}

/** On unless NIGHT_POLICY_OPINION is off. */
export function policyOn(setting: string | undefined = process.env.NIGHT_POLICY_OPINION): boolean {
	return (setting ?? "on").trim().toLowerCase() !== "off";
}

/** The arguments of one question: may this file be edited? */
export function policyArgs(path: string): string[] {
	return ["permissions", "check", "edit", "--target", path, "--json"];
}

/** Tirion's answer, or undefined when it cannot be read. */
export function readOpinion(stdout: string): { decision: string; reason: string } | undefined {
	try {
		const data = (JSON.parse(stdout) as { data?: { decision?: unknown; reason?: unknown } }).data;
		if (typeof data?.decision !== "string" || data.decision === "") return undefined;
		return { decision: data.decision, reason: typeof data.reason === "string" ? data.reason : "" };
	} catch {
		return undefined;
	}
}

/** The hold for these answers, or undefined when every answer that is not "Allow" was expected. */
export function holdReason(asks: PolicyAsk[]): string | undefined {
	const held = asks.filter((ask) => !ask.expected);
	if (held.length === 0) return undefined;
	const more = held.length > 1 ? ` and ${held.length - 1} more` : "";
	return `Tirion's permission policy would ask a person before a change to ${held[0].path}${more} (${held[0].reason || held[0].decision})`;
}

/** Ask Tirion's policy about each of these files. */
export async function askPolicy(target: string, paths: string[], kind: string, run: PolicyRun, tirion: string): Promise<PolicyRecord> {
	const record: PolicyRecord = { files: paths.length, allowed: 0, notAnswered: Math.max(0, paths.length - MAX_FILES), asks: [] };
	for (const path of paths.slice(0, MAX_FILES)) {
		const opinion = readOpinion((await run(tirion, policyArgs(path), { cwd: target, timeout: CHECK_TIMEOUT_MS })).stdout);
		if (!opinion) record.notAnswered += 1;
		else if (opinion.decision === "Allow") record.allowed += 1;
		else record.asks.push({ path, decision: opinion.decision, reason: opinion.reason, expected: kind === "package-update" && UPDATE_FILES.includes(path) });
	}
	const hold = holdReason(record.asks);
	if (hold) record.hold = hold;
	return record;
}

/**
 * The second opinion on the files a job branch changed. Keeps the record in the night's folder.
 * Gives the reason NightTrace must not merge the job itself, or undefined.
 */
export async function policyHold(nightDir: string, jobId: string, kind: string, target: string, run: PolicyRun = runCommand, tirion: string | undefined = findTirion(), git: string | undefined = findGit()): Promise<string | undefined> {
	if (!policyOn() || !tirion || !git) return undefined;
	const diff = await run(git, ["diff", "master...HEAD", "--name-status"], { cwd: target, timeout: CHECK_TIMEOUT_MS });
	if (diff.exitCode !== 0) return undefined;
	const paths = changedPaths(diff.stdout);
	if (paths.length === 0) return undefined;
	const record = await askPolicy(target, paths, kind, run, tirion);
	mkdirSync(join(nightDir, POLICY_DIR), { recursive: true });
	writeFileSync(join(nightDir, POLICY_DIR, `${jobId}.json`), JSON.stringify(record, null, 2) + LINE_BREAK);
	const expected = record.asks.length - record.asks.filter((ask) => !ask.expected).length;
	await appendLog("Checker", `${jobId}: Tirion's permission policy on ${record.files} changed file(s): ${record.allowed} allowed, ${record.asks.length} it would ask a person about (${expected} expected in a package update), ${record.notAnswered} not answered`);
	if (record.hold) await appendLog("Checker", `${jobId}: not merged by NightTrace: ${record.hold}`);
	return record.hold;
}

/** The policy records a night kept, by job. */
export function readPolicy(nightDir: string): { job: string; record: PolicyRecord | undefined }[] {
	const dir = join(nightDir, POLICY_DIR);
	if (!existsSync(dir)) return [];
	return readdirSync(dir)
		.filter((file) => file.endsWith(".json"))
		.sort((a, b) => a.localeCompare(b))
		.map((file) => {
			const job = file.slice(0, -".json".length);
			try {
				return { job, record: JSON.parse(readFileSync(join(dir, file), "utf8")) as PolicyRecord };
			} catch {
				return { job, record: undefined };
			}
		});
}

/** The hold a night kept for one job, or undefined. The Reviewer leaves such a pull request for a person. */
export function keptPolicyHold(nightDir: string, jobId: string): string | undefined {
	return readPolicy(nightDir).find((entry) => entry.job === jobId)?.record?.hold;
}

/** The check "Tirion policy" of npm run verify: every record can be read, and its hold is the one its answers give. */
export function checkPolicy(night: string, nightDir: string): Check {
	const name = "Tirion policy";
	const all = readPolicy(nightDir);
	const bad: string[] = [];
	let files = 0;
	let asks = 0;
	let holds = 0;
	for (const { job, record } of all) {
		if (!record || !Array.isArray(record.asks) || typeof record.files !== "number") {
			bad.push(`${job}: the record cannot be read`);
			continue;
		}
		files += record.files;
		asks += record.asks.length;
		if (record.hold) holds += 1;
		if (holdReason(record.asks) !== record.hold) bad.push(`${job}: the hold is not the one its answers give`);
	}
	const detail = [`${all.length} job(s): Tirion's policy was asked about ${files} changed file(s), would ask a person about ${asks}, and ${holds} job(s) were left for a person`, ...bad.slice(0, 5)].join("; ");
	return { night, name, result: bad.length === 0 ? "PASS" : "FAIL", detail };
}
