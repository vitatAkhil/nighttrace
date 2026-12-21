/**
 * Exact-commit checks before a merge.
 * A SonarQube result counts only for the commit that SonarQube analysed. Before NightTrace merges
 * a PR, the commit SonarCloud analysed must be the PR's latest commit, and GitHub must merge only
 * that commit (gh pr merge --match-head-commit), so a later push is never merged unchecked.
 */

/** Why the SonarQube result does not belong to the PR's latest commit; undefined when it does. */
export function shaMismatch(headSha: string, analysedSha: string): string | undefined {
	if (!headSha) return "GitHub did not give the PR's latest commit";
	if (!analysedSha) return "SonarQube has not analysed this PR yet";
	if (analysedSha !== headSha) {
		return `SonarQube analysed commit ${analysedSha.slice(0, 7)}, but the PR's latest commit is ${headSha.slice(0, 7)}`;
	}
	return undefined;
}

/** The commit SonarCloud analysed for a pull request, or "" when it has not analysed it or cannot be asked. */
export async function sonarAnalysedSha(projectKey: string, prNumber: number, fetchFn: typeof fetch = fetch): Promise<string> {
	const host = process.env.SONAR_HOST_URL ?? "https://sonarcloud.io";
	const headers: Record<string, string> = { Accept: "application/json" };
	if (process.env.SONAR_TOKEN) headers.Authorization = `Bearer ${process.env.SONAR_TOKEN}`;
	try {
		const url = `${host}/api/project_pull_requests/list?project=${encodeURIComponent(projectKey)}`;
		const resp = await fetchFn(url, { headers, signal: AbortSignal.timeout(15_000) });
		if (!resp.ok) return "";
		const data = (await resp.json()) as { pullRequests?: Array<{ key?: string; commit?: { sha?: string } }> };
		return data.pullRequests?.find((p) => p.key === String(prNumber))?.commit?.sha ?? "";
	} catch {
		return "";
	}
}

/** The gh arguments that merge a PR only while its latest commit is still headSha. */
export function mergeArgs(prNumber: number, repo: string, headSha: string): string[] {
	return ["pr", "merge", String(prNumber), "--squash", "--delete-branch", "--match-head-commit", headSha, "--repo", repo];
}

/** Why the saved test runs do not belong to the PR's latest commit; undefined when they do. */
export function testedMismatch(headSha: string, testedSha: string | undefined): string | undefined {
	if (!testedSha) return "NightTrace kept no test runs for this PR";
	if (testedSha !== headSha) {
		return `the test runs are for commit ${testedSha.slice(0, 7)}, but the PR's latest commit is ${headSha.slice(0, 7)}`;
	}
	return undefined;
}
