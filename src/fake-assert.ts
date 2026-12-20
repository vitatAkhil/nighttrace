/**
 * Fake fixes for "add an assertion" issues (SonarQube S2699).
 * On night 2 (ws fork, PR #7) the model added `assert.ok(true); // Added assertion to satisfy SonarQube`.
 * An assertion that can never fail, or one added only to satisfy SonarQube, hides the issue
 * without testing anything, so NightTrace must not push it and the Reviewer must not merge it.
 */

/** Assertions that can never fail, such as assert.ok(true), assert(1) or expect(true).toBe(true). */
const ALWAYS_TRUE: RegExp[] = [
	/\bassert(?:\.ok)?\(\s*(?:true|1|!0|!!1)\s*[,)]/,
	/\bexpect\(\s*(?:true|1)\s*\)\.(?:toBe|toEqual)\(\s*(?:true|1)\s*\)/,
	/\bexpect\(\s*(?:true|1)\s*\)\.toBeTruthy\(\s*\)/,
];

/** An equality assertion and the text between its brackets, such as assert.strictEqual(a, a). */
const EQUALITY = /\bassert\.(?:equal|strictEqual|deepEqual|deepStrictEqual)\(([^()]*)\)/;

/** True when an equality assertion compares a value with itself, such as assert.strictEqual(a, a). */
function comparesWithItself(line: string): boolean {
	const match = EQUALITY.exec(line);
	if (!match) return false;
	const [first, second] = match[1].split(",").map((arg) => arg.trim());
	return first !== "" && first === second;
}

/** An assertion call on the line. */
const ASSERTION = /\b(?:assert|expect)\b/;

/** Words that show a line was added only to make SonarQube quiet. */
const FOR_SONAR = /\b(?:satisfy|silence|please|quiet)\s+sonar/i;

/** The added lines of a unified diff, without the + sign and without the file header lines. */
function addedLines(diff: string): string[] {
	return diff
		.split("\n")
		.filter((line) => line.startsWith("+") && !line.startsWith("+++"))
		.map((line) => line.slice(1).trim());
}

/**
 * Why a change is a fake fix, or undefined when it is not.
 * Only added lines count: an assertion that is always true, or an assertion whose comment says
 * it is there to satisfy SonarQube. Both reasons end with "so it only hides the SonarQube issue".
 */
export function fakeFixReason(diff: string): string | undefined {
	for (const line of addedLines(diff)) {
		const shown = line.slice(0, 80);
		if (ALWAYS_TRUE.some((re) => re.test(line)) || comparesWithItself(line)) {
			return `it adds an assertion that is always true (${shown}), so it only hides the SonarQube issue`;
		}
		if (ASSERTION.test(line) && FOR_SONAR.test(line)) {
			return `it adds an assertion only to satisfy SonarQube (${shown}), so it only hides the SonarQube issue`;
		}
	}
	return undefined;
}