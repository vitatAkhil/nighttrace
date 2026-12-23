/**
 * The words that say how a night went: how many fixes were merged, what waits and what was given up.
 *
 * A night with no merge must not look like a good night, so it gets its own words: "No fix was merged".
 * The Morning Brief's email uses them.
 */

/** "No job", "1 job" or "3 jobs", with the right words for each. */
function count(n: number, one: string, many: string): string {
	if (n === 0) return `No ${one}`;
	return n === 1 ? `1 ${one}` : `${n} ${many}`;
}

/** "12 fixes merged", "1 fix merged" or "No fix was merged". */
export function headline(merged: number): string {
	return merged === 0 ? "No fix was merged" : count(merged, "fix merged", "fixes merged");
}

/** "1 pull request waits. 3 jobs were given up." */
export function resultSentence(waiting: number, gaveUp: number): string {
	return `${count(waiting, "pull request waits", "pull requests wait")}. ${count(gaveUp, "job was given up", "jobs were given up")}.`;
}