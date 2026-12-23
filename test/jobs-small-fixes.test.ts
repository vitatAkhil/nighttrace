/**
 * Three small faults in the Checker's helpers: a blank reason for a failed gate, a stash pop
 * after a stash that saved nothing, and tests known only under test/.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { failedGateText, isTestPath, madeStash, mergeHoldReason } from "../dist/agents/jobs.js";
const TAB = String.fromCharCode(9);
test("the reason for a failed gate comes from SonarQube's conditions in ERROR", () => {
	const projectStatus = {
		status: "ERROR",
		conditions: [
			{ status: "OK", metricKey: "new_reliability_rating", comparator: "GT", errorThreshold: "1", actualValue: "1" },
			{ status: "ERROR", metricKey: "new_duplicated_lines_density", comparator: "GT", errorThreshold: "3", actualValue: "4.8" },
			{ status: "ERROR", metricKey: "new_coverage", comparator: "LT", errorThreshold: "80", actualValue: "61.2" },
		],
	};
	assert.equal(failedGateText(projectStatus), "new_duplicated_lines_density is 4.8 (limit 3); new_coverage is 61.2 (limit 80)");
});

test("a gate answer without conditions gives an empty reason, not an error", () => {
	assert.equal(failedGateText(undefined), "");
	assert.equal(failedGateText({ status: "ERROR" }), "");
});

test("git stash that saved nothing is not followed by a pop", () => {
	assert.equal(madeStash("No local changes to save"), false);
	assert.equal(madeStash("Saved working directory and index state WIP on nighttrace/pkg-a: 1a2b3c4 msg"), true);
});

test("a test file is known by its folder or its name, at any depth", () => {
	for (const path of ["test/a.js", "tests/unit/a.js", "packages/core/test/a.js", "src/__tests__/a.ts", "src/a.test.ts", "lib/b.spec.js", "lib/c.test.mjs"]) {
		assert.equal(isTestPath(path), true, path);
	}
	for (const path of ["src/a.ts", "lib/latest.js", "src/testing.ts", "docs/test.md", "package.json"]) {
		assert.equal(isTestPath(path), false, path);
	}
});

test("a fix that changes a test outside test/ is held for a person", () => {
	assert.equal(mergeHoldReason(["2", "1", "src/a.test.ts"].join(TAB) + String.fromCharCode(10) + ["1", "1", "src/a.ts"].join(TAB), ""), "the fix also changes tests");
	assert.equal(mergeHoldReason(["2", "1", "tests/a.js"].join(TAB), ""), "the fix also changes tests");
});