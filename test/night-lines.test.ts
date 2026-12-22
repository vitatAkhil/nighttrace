/**
 * The night log and the runner must not call a failure a normal end.
 *  - A round that Omega did not finish was logged as "no new jobs".
 *  - A report run that failed still ended with a plain "Night finished".
 *  - The runner looked for "Night finished" in the last lines of a log that all nights share, so a night that
 *    died before it wrote a line could be taken for finished because of the night before.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { finishedLine, noJobsLine } from "../dist/night.js";

test("a round that succeeded with no jobs says: no new jobs", () => {
	assert.equal(noJobsLine(4, "succeeded"), "round 4: no new jobs");
	assert.equal(noJobsLine(4, undefined), "round 4: no new jobs");
});

test("a round that Omega did not finish says so", () => {
	assert.equal(noJobsLine(4, "failed"), "round 4: Omega ended the round as failed, so no jobs were read from it");
});

test("the last line of the night says when the morning report was not written", () => {
	assert.equal(finishedLine("2026-12-23T05:00:10+05:30", 9, "succeeded"), "Night finished: 2026-12-23T05:00:10+05:30 after 9 rounds");
	assert.equal(finishedLine("2026-12-23T05:00:10+05:30", 9, undefined), "Night finished: 2026-12-23T05:00:10+05:30 after 9 rounds");
	assert.equal(finishedLine("2026-12-23T05:00:10+05:30", 9, "failed"), "Night finished: 2026-12-23T05:00:10+05:30 after 9 rounds; the morning report was not written (Omega ended the report run as failed)");
});

test("the runner calls a night finished only after exit code 0", () => {
	const script = readFileSync(new URL("../scripts/run-night.sh", import.meta.url), "utf8");
	const line = script.split(String.fromCharCode(10)).find((l) => l.includes("the night finished normally")) ?? "";
	assert.ok(line.trimStart().startsWith('if [ "$code" = 0 ] && tail -3 '), line);
});