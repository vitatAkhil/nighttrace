/**
 * The mutation demo (src/mutants.ts): the tests of the safety checks notice a defect planted in those checks.
 *   - every planted defect is caught, and the same tests pass on the untouched code
 *   - a defect that no test of the named file looks at is reported as missed, and so is one that cannot be planted
 *   - the repository's own built code is the same before and after
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";

const { MUTANTS, formatMutants, mutantsSummary, runMutants } = await import("../dist/mutants.js");

test("mutants: every planted defect in a safety check is caught by the tests, and the untouched code passes them", () => {
	const before = MUTANTS.map((m: { file: string }) => readFileSync(`dist/${m.file}`, "utf8"));
	const run = runMutants();
	assert.deepEqual(run.control, []);
	assert.deepEqual(run.results.filter((r: { caught: boolean }) => !r.caught), []);
	assert.equal(run.passed, true);
	assert.equal(run.results.length, 11);
	assert.equal(mutantsSummary(run), "mutation demo passed: 11 of 11 planted defects caught by the tests");
	assert.equal(formatMutants(run)[0], "CAUGHT  failed-test-run: a job counts as verified although one of its test runs failed (test/evidence.test.ts)");
	assert.deepEqual(MUTANTS.map((m: { file: string }) => readFileSync(`dist/${m.file}`, "utf8")), before, "the repository's built code is untouched");
});

test("mutants: a defect that the named tests do not look at is reported as missed, and so is one that cannot be planted", () => {
	const unseen = { ...MUTANTS[5], id: "unseen", test: "auto-merge.test.ts" };
	const absent = { ...MUTANTS[0], id: "absent", find: "no such text in the file" };
	const run = runMutants([unseen, absent]);
	assert.equal(run.passed, false);
	assert.deepEqual(run.results.map((r: { id: string; caught: boolean }) => [r.id, r.caught]), [["unseen", false], ["absent", false]]);
	assert.equal(run.results[1].note, "the text to change is in dist/evidence.js 0 times, not once");
	assert.equal(mutantsSummary(run), "mutation demo FAILED: 0 of 2 planted defects caught by the tests");
	assert.match(formatMutants(run)[1], /^MISSED  absent: .* - the text to change is in dist.evidence.js 0 times, not once$/);
	assert.equal(mutantsSummary({ control: ["x.test.ts"], results: [], passed: false }), "mutation demo FAILED: 0 of 0 planted defects caught by the tests; x.test.ts failed on the untouched code");
});
