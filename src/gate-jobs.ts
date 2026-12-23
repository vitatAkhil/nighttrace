/**
 * Jobs from main's quality gate.
 *
 * On night 6 the gate on main was red because of new duplicated lines (4.8%, limit 3%; 2 lines in one file).
 * SonarQube has no issue in its list for that: duplication is only a measure of the gate. So the Scout did not
 * see it, no job was made, and NightTrace read "main is red" all night and never tried to repair it.
 * Here a failed duplication condition becomes entries like SonarQube issues, one per file, and the Lead makes jobs from them.
 */
export const GATE_RULE = "nighttrace:main-gate";

export interface GateIssue { key: string; type: string; severity: string; file: string; message: string; rule: string }

/** The key becomes part of a git branch name, so it has only letters, digits and "-". */
export function gateIssueKey(file: string): string {
	return "gate-dup-" + file.replace(/[^A-Za-z0-9]/g, "-");
}

/** One entry for each of the files with the most new duplicated lines, at most max. */
export function duplicationIssues(condition: { actualValue?: string; errorThreshold?: string } | undefined, files: { path: string; lines: number }[], max = 3): GateIssue[] {
	if (!condition) return [];
	const actual = condition.actualValue ? Number(condition.actualValue).toFixed(1) : "?";
	const worst = files.filter((f) => f.lines > 0).sort((a, b) => b.lines - a.lines || a.path.localeCompare(b.path)).slice(0, max);
	return worst.map((f) => ({ key: gateIssueKey(f.path), type: "CODE_SMELL", severity: "MAJOR", file: f.path, rule: GATE_RULE, message: `Main's quality gate fails: new duplicated lines are ${actual}% (limit ${condition.errorThreshold ?? "?"}%). Remove the ${f.lines} duplicated new line(s) in this file by reusing the code that is already there` }));
}

interface GateAnswer { projectStatus?: { conditions?: { status?: string; metricKey?: string; actualValue?: string; errorThreshold?: string }[] } }
interface TreeAnswer { components?: { path?: string; measures?: { period?: { value?: string }; periods?: { value?: string }[] }[] }[] }

async function getJson<T>(url: string, fetchFn: typeof fetch): Promise<T> {
	const headers: Record<string, string> = { Accept: "application/json" };
	if (process.env.SONAR_TOKEN) headers.Authorization = `Bearer ${process.env.SONAR_TOKEN}`;
	const resp = await fetchFn(url, { headers, signal: AbortSignal.timeout(15_000) });
	if (!resp.ok) throw new Error(`SonarQube answered ${resp.status}`);
	return (await resp.json()) as T;
}

/** The entries for main's gate as it is now. A failed read gives none: it must never stop the Scout. */
export async function readGateIssues(projectKey: string, fetchFn: typeof fetch = fetch): Promise<GateIssue[]> {
	if (!projectKey) return [];
	const key = encodeURIComponent(projectKey);
	try {
		const gate = await getJson<GateAnswer>(`https://sonarcloud.io/api/qualitygates/project_status?projectKey=${key}`, fetchFn);
		const failed = gate.projectStatus?.conditions?.find((c) => c.status === "ERROR" && c.metricKey === "new_duplicated_lines_density");
		if (!failed) return [];
		const tree = await getJson<TreeAnswer>(`https://sonarcloud.io/api/measures/component_tree?component=${key}&metricKeys=new_duplicated_lines&metricSort=new_duplicated_lines&metricSortFilter=withMeasuresOnly&s=metricPeriod&metricPeriodSort=1&asc=false&ps=20&qualifiers=FIL`, fetchFn);
		const files = (tree.components ?? []).map((c) => ({ path: c.path ?? "", lines: Number(c.measures?.[0]?.periods?.[0]?.value ?? c.measures?.[0]?.period?.value ?? 0) }));
		return duplicationIssues(failed, files.filter((f) => f.path));
	} catch {
		return [];
	}
}
