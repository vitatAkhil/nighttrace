/**
 * Quality gate snapshots: what SonarQube says about one analysis of a branch, kept as evidence.
 *
 * - newCode is SonarQube's own quality gate. It checks new code only.
 * - overall is NightTrace's overall check: the same limits that the gate uses for new code,
 *   applied to the whole code (new duplicated lines 3% becomes duplicated lines 3%).
 *   SonarQube does not run this check itself, so the report always names it as NightTrace's check.
 *
 * Both results come from one SonarQube analysis, so they belong to one commit (analysedSha).
 * Nothing here is inferred from a job's status: no snapshot means nothing is verified.
 */
import { writeState } from "./state.js";

export type Scope = "new" | "overall";
export type ConditionStatus = "OK" | "ERROR" | "NO_VALUE";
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
	status: "OK" | "ERROR";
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

/**
 * Read SonarQube's gate and NightTrace's overall check for the latest analysis of a branch ("" is the main branch).
 * Returns undefined when SonarQube cannot be read, has no analysis or no gate conditions, or when a new analysis
 * arrived while NightTrace was reading (then the numbers might mix two commits).
 */
export async function readGateSnapshot(
	projectKey: string,
	branch = "",
	fetchFn: typeof fetch = fetch,
	now: () => Date = () => new Date(),
): Promise<QualityGateSnapshot | undefined> {
	const host = process.env.SONAR_HOST_URL ?? "https://sonarcloud.io";
	try {
		const first = await latestAnalysis(host, projectKey, branch, fetchFn);
		if (!first) return undefined;
		const gate = await getJson(`${host}/api/qualitygates/project_status?analysisId=${encodeURIComponent(first.id)}`, fetchFn);
		const raw: any[] = gate.projectStatus?.conditions ?? [];
		if (raw.length === 0) return undefined;
		const newConditions: GateCondition[] = raw.map((c) => {
			const status: ConditionStatus = c.status === "ERROR" || c.status === "OK" ? c.status : "NO_VALUE";
			return { metric: String(c.metricKey), scope: "new", comparator: c.comparator === "LT" ? "LT" : "GT", threshold: toNumber(c.errorThreshold) ?? 0, actual: toNumber(c.actualValue), status };
		});
		const where = branch ? `&branch=${encodeURIComponent(branch)}` : "";
		const metrics = newConditions.map((c) => overallMetric(c.metric)).join(",");
		const measures = await getJson(`${host}/api/measures/component?component=${encodeURIComponent(projectKey)}${where}&metricKeys=${metrics}`, fetchFn);
		const values = new Map<string, number | undefined>();
		for (const m of measures.component?.measures ?? []) values.set(String(m.metric), toNumber(m.value));
		const overallConditions: GateCondition[] = newConditions.map((c) => {
			const metric = overallMetric(c.metric);
			const actual = values.get(metric);
			return { metric, scope: "overall", comparator: c.comparator, threshold: c.threshold, actual, status: judge(c.comparator, c.threshold, actual) };
		});
		const second = await latestAnalysis(host, projectKey, branch, fetchFn);
		if (second?.id !== first.id) return undefined;
		return {
			projectKey,
			branch,
			analysisId: first.id,
			analysedSha: first.sha,
			analysedAt: first.date,
			collectedAt: now().toISOString(),
			newCode: { scope: "new", status: gate.projectStatus?.status === "OK" ? "OK" : "ERROR", source: "SonarQube quality gate", conditions: newConditions },
			overall: { scope: "overall", status: overallConditions.some((c) => c.status === "ERROR") ? "ERROR" : "OK", source: "NightTrace overall check", conditions: overallConditions },
		};
	} catch {
		return undefined;
	}
}

/**
 * The result for a commit. SUCCESS only when SonarQube's gate (new code) and NightTrace's overall check
 * both passed for exactly that commit. PARTIAL when one of them passed. BLOCKED when neither passed,
 * or when nothing could be verified for that commit.
 */
export function gateVerdict(snapshot: QualityGateSnapshot | undefined, finalSha: string): { verdict: Verdict; reason: string } {
	if (!snapshot) return { verdict: "BLOCKED", reason: "SonarQube has no readable analysis, so nothing is verified" };
	if (!finalSha || snapshot.analysedSha !== finalSha) {
		return { verdict: "BLOCKED", reason: `SonarQube analysed ${snapshot.analysedSha.slice(0, 7)}, not the final commit ${finalSha.slice(0, 7) || "(unknown)"}` };
	}
	const newOk = snapshot.newCode.status === "OK";
	const overallOk = snapshot.overall.status === "OK";
	if (newOk && overallOk) return { verdict: "SUCCESS", reason: "new code and overall code both passed on the final commit" };
	const failed = [...snapshot.newCode.conditions, ...snapshot.overall.conditions].filter((c) => c.status === "ERROR").map(conditionText);
	return { verdict: newOk || overallOk ? "PARTIAL" : "BLOCKED", reason: failed.length > 0 ? `failed: ${failed.join("; ")}` : "SonarQube's gate did not pass" };
}

/** Save a snapshot as runs/<night>/gate-<name>.json (written whole, then renamed). */
export function saveSnapshot(nightDir: string, name: string, snapshot: QualityGateSnapshot): string {
	const path = `${nightDir}/gate-${name}.json`;
	writeState(path, snapshot);
	return path;
}
