/**
 * Quality gate snapshots: what SonarQube says about one analysis of a branch, kept as evidence.
 *
 * - newCode is SonarQube's own quality gate. It checks new code only.
 * - overall is NightTrace's overall check: the same limits that the gate uses for new code,
 *   applied to the whole code (new duplicated lines 3% becomes duplicated lines 3%).
 *   SonarQube does not run this check itself, so the report always names it as NightTrace's check.
 *
 * Both results come from one SonarQube analysis, so they belong to one commit (analysedSha): the gate is read
 * by the analysis id, and the overall numbers from SonarQube's measure history at that analysis's date.
 * A condition without a measurement is never a pass: its result is UNKNOWN, and so is the scope's.
 * Nothing here is inferred from a job's status: no snapshot means nothing is verified, and the reason is kept.
 */
import { writeState } from "./state.js";

export type Scope = "new" | "overall";
export type ConditionStatus = "OK" | "ERROR" | "NO_VALUE";
/** A scope's result: UNKNOWN when SonarQube gave no pass or fail, or a condition has no measurement. */
export type GateStatus = "OK" | "ERROR" | "UNKNOWN";
export type Verdict = "SUCCESS" | "PARTIAL" | "BLOCKED";

export interface GateCondition {
	/** The SonarQube metric, for example new_duplicated_lines_density or duplicated_lines_density. */
	metric: string;
	scope: Scope;
	/** GT: the condition fails when the value is greater than the threshold; LT: when it is less. */
	comparator: "GT" | "LT";
	threshold: number;
	/** The measured value; undefined when SonarQube has no value for it. */
	actual?: number;
	status: ConditionStatus;
}

export interface GateResult {
	scope: Scope;
	status: GateStatus;
	/** Who decided: "SonarQube quality gate" or "NightTrace overall check". */
	source: string;
	conditions: GateCondition[];
}

export interface QualityGateSnapshot {
	projectKey: string;
	/** The branch; empty for the project's main branch. */
	branch: string;
	analysisId: string;
	/** The commit SonarQube analysed. */
	analysedSha: string;
	/** When SonarQube analysed it. */
	analysedAt: string;
	/** When NightTrace read it. */
	collectedAt: string;
	newCode: GateResult;
	overall: GateResult;
}

/** What one read of SonarQube gave: a snapshot, or none and why not. */
export interface GateReading {
	snapshot?: QualityGateSnapshot;
	reason: string;
}

const SPECIAL_METRICS: Record<string, string> = {
	new_maintainability_rating: "sqale_rating",
	new_technical_debt: "sqale_index",
	new_sqale_debt_ratio: "sqale_debt_ratio",
};

const METRIC_NAMES: Record<string, string> = {
	reliability_rating: "reliability rating",
	security_rating: "security rating",
	sqale_rating: "maintainability rating",
	duplicated_lines_density: "duplicated lines %",
	security_hotspots_reviewed: "security hotspots reviewed %",
	coverage: "coverage %",
};

/** The overall metric that matches a new-code metric (SonarQube names maintainability sqale_rating). */
export function overallMetric(newMetric: string): string {
	return SPECIAL_METRICS[newMetric] ?? newMetric.replace(/^new_/, "");
}

/** ERROR when the value is past the limit, NO_VALUE when there is no value. */
export function judge(comparator: "GT" | "LT", threshold: number, actual: number | undefined): ConditionStatus {
	if (actual === undefined) return "NO_VALUE";
	const failed = comparator === "GT" ? actual > threshold : actual < threshold;
	return failed ? "ERROR" : "OK";
}

/** A short line for one condition, for example "overall reliability rating is C (limit A)". */
export function conditionText(c: GateCondition): string {
	const base = overallMetric(c.metric);
	const name = METRIC_NAMES[base] ?? base.replace(/_/g, " ");
	const rating = base.endsWith("_rating");
	const show = (n: number) => (rating ? "ABCDE"[Math.round(n) - 1] ?? String(n) : String(n));
	const value = c.actual === undefined ? "not measured" : show(c.actual);
	return `${c.scope} ${name} is ${value} (limit ${show(c.threshold)})`;
}

function toNumber(value: unknown): number | undefined {
	if (value === undefined || value === null || value === "") return undefined;
	const n = Number(value);
	return Number.isNaN(n) ? undefined : n;
}

async function getJson(url: string, fetchFn: typeof fetch): Promise<any> {
	const headers: Record<string, string> = { Accept: "application/json" };
	if (process.env.SONAR_TOKEN) headers.Authorization = `Bearer ${process.env.SONAR_TOKEN}`;
	const resp = await fetchFn(url, { headers, signal: AbortSignal.timeout(15_000) });
	if (!resp.ok) throw new Error(`SonarQube answered ${resp.status}`);
	return resp.json();
}

/** The latest analysis of a branch: its id, commit and date; undefined when there is none. */
async function latestAnalysis(host: string, projectKey: string, branch: string, fetchFn: typeof fetch) {
	const where = branch ? `&branch=${encodeURIComponent(branch)}` : "";
	const data = await getJson(`${host}/api/project_analyses/search?project=${encodeURIComponent(projectKey)}${where}&ps=1`, fetchFn);
	const a = data.analyses?.[0];
	if (!a?.key || !a?.revision) return undefined;
	return { id: String(a.key), sha: String(a.revision), date: String(a.date ?? "") };
}

/** Overall values from SonarQube's measure history: only values recorded at exactly the analysis's date. */
async function valuesAt(host: string, projectKey: string, branch: string, metrics: string[], date: string, fetchFn: typeof fetch) {
	const where = branch ? `&branch=${encodeURIComponent(branch)}` : "";
	const at = encodeURIComponent(date);
	const url = `${host}/api/measures/search_history?component=${encodeURIComponent(projectKey)}${where}&metrics=${metrics.join(",")}&from=${at}&to=${at}&ps=10`;
	const data = await getJson(url, fetchFn);
	const values = new Map<string, number | undefined>();
	for (const m of data.measures ?? []) {
		const entry = (m.history ?? []).find((h: { date?: string }) => h.date === date);
		if (entry) values.set(String(m.metric), toNumber(entry.value));
	}
	return values;
}

/** OK only when every condition passed; ERROR when one failed; otherwise UNKNOWN (a condition has no measurement). */
export function resultStatus(conditions: GateCondition[]): GateStatus {
	if (conditions.some((c) => c.status === "ERROR")) return "ERROR";
	return conditions.length > 0 && conditions.every((c) => c.status === "OK") ? "OK" : "UNKNOWN";
}

/** SonarQube's own gate status: OK or ERROR; anything else (NONE, WARN, missing) is UNKNOWN. */
function sonarStatus(status: unknown): GateStatus {
	return status === "OK" || status === "ERROR" ? status : "UNKNOWN";
}

/** The reason for a failed read: SonarQube's answer, or why it could not be reached. */
function readFailure(err: unknown): string {
	const message = err instanceof Error ? err.message : String(err);
	return message.startsWith("SonarQube answered") ? message : `could not reach SonarQube: ${message}`;
}

/**
 * Read SonarQube's gate and NightTrace's overall check for the latest analysis of a branch ("" is the main branch).
 * The gate is read by the analysis id and the overall numbers at the analysis's date, so all of it belongs to
 * one analysis and one commit. Gives no snapshot, with the reason, when SonarQube cannot be read, has no analysis
 * or no gate conditions, or when a new analysis arrived while NightTrace was reading (the numbers might mix two commits).
 */
export async function readGateEvidence(
	projectKey: string,
	branch = "",
	fetchFn: typeof fetch = fetch,
	now: () => Date = () => new Date(),
): Promise<GateReading> {
	const host = process.env.SONAR_HOST_URL ?? "https://sonarcloud.io";
	try {
		const first = await latestAnalysis(host, projectKey, branch, fetchFn);
		const which = branch ? `branch ${branch}` : "the main branch";
		if (!first) return { reason: `SonarQube has no analysis of ${which} of ${projectKey}` };
		const gate = await getJson(`${host}/api/qualitygates/project_status?analysisId=${encodeURIComponent(first.id)}`, fetchFn);
		const raw: any[] = gate.projectStatus?.conditions ?? [];
		if (raw.length === 0) return { reason: `SonarQube's quality gate has no conditions for analysis ${first.id}` };
		const newConditions: GateCondition[] = raw.map((c) => {
			const status: ConditionStatus = c.status === "ERROR" || c.status === "OK" ? c.status : "NO_VALUE";
			return { metric: String(c.metricKey), scope: "new", comparator: c.comparator === "LT" ? "LT" : "GT", threshold: toNumber(c.errorThreshold) ?? 0, actual: toNumber(c.actualValue), status };
		});
		const values = await valuesAt(host, projectKey, branch, newConditions.map((c) => overallMetric(c.metric)), first.date, fetchFn);
		const overallConditions: GateCondition[] = newConditions.map((c) => {
			const metric = overallMetric(c.metric);
			const actual = values.get(metric);
			return { metric, scope: "overall", comparator: c.comparator, threshold: c.threshold, actual, status: judge(c.comparator, c.threshold, actual) };
		});
		const second = await latestAnalysis(host, projectKey, branch, fetchFn);
		if (second?.id !== first.id) return { reason: `a new SonarQube analysis (${second?.id ?? "none"}) arrived while NightTrace read analysis ${first.id}` };
		const snapshot: QualityGateSnapshot = {
			projectKey,
			branch,
			analysisId: first.id,
			analysedSha: first.sha,
			analysedAt: first.date,
			collectedAt: now().toISOString(),
			newCode: { scope: "new", status: sonarStatus(gate.projectStatus?.status), source: "SonarQube quality gate", conditions: newConditions },
			overall: { scope: "overall", status: resultStatus(overallConditions), source: "NightTrace overall check", conditions: overallConditions },
		};
		return { snapshot, reason: `read analysis ${first.id} of commit ${first.sha.slice(0, 7)}` };
	} catch (err) {
		return { reason: readFailure(err) };
	}
}

/** The snapshot readGateEvidence gives, or undefined. */
export async function readGateSnapshot(
	projectKey: string,
	branch = "",
	fetchFn: typeof fetch = fetch,
	now: () => Date = () => new Date(),
): Promise<QualityGateSnapshot | undefined> {
	return (await readGateEvidence(projectKey, branch, fetchFn, now)).snapshot;
}

/**
 * The result for a commit. SUCCESS only when SonarQube's gate (new code) and NightTrace's overall check
 * both passed for exactly that commit. PARTIAL when one of them passed. BLOCKED when neither passed,
 * or when nothing could be verified for that commit (why: the reason no snapshot was read).
 * A condition without a measurement is never a pass: it is listed as not verified.
 */
export function gateVerdict(
	snapshot: QualityGateSnapshot | undefined,
	finalSha: string,
	why = "SonarQube has no readable analysis",
): { verdict: Verdict; reason: string } {
	if (!snapshot) return { verdict: "BLOCKED", reason: `${why}, so nothing is verified` };
	if (!finalSha || snapshot.analysedSha !== finalSha) {
		return { verdict: "BLOCKED", reason: `SonarQube analysed ${snapshot.analysedSha.slice(0, 7)}, not the final commit ${finalSha.slice(0, 7) || "(unknown)"}` };
	}
	const newOk = snapshot.newCode.status === "OK";
	const overallOk = snapshot.overall.status === "OK";
	if (newOk && overallOk) return { verdict: "SUCCESS", reason: "new code and overall code both passed on the final commit" };
	const failed = [...snapshot.newCode.conditions, ...snapshot.overall.conditions].filter((c) => c.status === "ERROR").map(conditionText);
	const unverified = snapshot.overall.conditions.filter((c) => c.status === "NO_VALUE").map(conditionText);
	if (snapshot.newCode.status === "UNKNOWN") unverified.unshift("SonarQube's quality gate gave no pass or fail");
	const parts = [failed.length > 0 ? `failed: ${failed.join("; ")}` : "", unverified.length > 0 ? `not verified: ${unverified.join("; ")}` : ""].filter(Boolean);
	return { verdict: newOk || overallOk ? "PARTIAL" : "BLOCKED", reason: parts.join("; ") || "SonarQube's gate did not pass" };
}

/** Save a snapshot as runs/<night>/gate-<name>.json (written whole, then renamed). */
export function saveSnapshot(nightDir: string, name: string, snapshot: QualityGateSnapshot): string {
	const path = `${nightDir}/gate-${name}.json`;
	writeState(path, snapshot);
	return path;
}
