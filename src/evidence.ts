/**
 * A job's evidence: what the Checker saw on the exact commit it pushed, kept in the job's record (jobs/<id>.job.json).
 * The Morning Brief counts a fix as verified only from this evidence, never from the job's status:
 * three test runs that all passed, the Checker's guard, and SonarQube's gate on the PR, read after SonarQube
 * analysed exactly that commit. A check that did not run is NOT_RUN, never PASS.
 */
export type CheckResult = "PASS" | "FAIL" | "NOT_RUN";

export interface JobEvidence {
	/** The commit the Checker pushed and SonarQube analysed. */
	sha: string;
	/** The npm test runs on that commit. */
	tests: { runs: number; passed: number };
	/** The Checker's guard: fake fixes, weakened tests, deleted tests, files out of scope. */
	guard: CheckResult;
	/** SonarQube's quality gate on the PR. */
	sonar: CheckResult;
	checkedAt: string;
}

/** The test runs a verified fix needs: the Checker runs the tests 3 times. */
export const REQUIRED_TEST_RUNS = 3;

/** PASS for SonarQube's OK, FAIL for ERROR, and NOT_RUN for anything else (the gate was not read). */
function gateResult(gate: string): CheckResult {
	if (gate === "OK") return "PASS";
	return gate === "ERROR" ? "FAIL" : "NOT_RUN";
}

/** The evidence for one job: its commit, its test runs, whether the guard passed, and SonarQube's answer. */
export function jobEvidence(
	sha: string,
	testRuns: { passed: boolean }[],
	guardPassed: boolean,
	gate: string,
	now: () => Date = () => new Date(),
): JobEvidence {
	return {
		sha,
		tests: { runs: testRuns.length, passed: testRuns.filter((r) => r.passed).length },
		guard: guardPassed ? "PASS" : "FAIL",
		sonar: gateResult(gate),
		checkedAt: now().toISOString(),
	};
}

/** True only when the evidence shows 3 test runs that all passed, the guard passed, and SonarQube's gate passed on a known commit. */
export function verifiedByEvidence(e: JobEvidence | undefined): boolean {
	if (!e || !/^[0-9a-f]{40}$/.test(e.sha)) return false;
	return e.tests.runs >= REQUIRED_TEST_RUNS && e.tests.passed === e.tests.runs && e.guard === "PASS" && e.sonar === "PASS";
}
