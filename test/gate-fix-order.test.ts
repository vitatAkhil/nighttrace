/**
 * Two faults a review found in the Checker:
 *  - after a failed gate, the guard ran before the gate fix was committed. The guard reads the branch's commits,
 *    so it checked the old commit, and the new one was recorded as "guard passed";
 *  - giving up committed whatever was in the working tree on the branch that happened to be checked out, which
 *    could be master or another job's branch.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { onJobBranch } from "../dist/agents/jobs.js";

test("giving up commits only on the job's own branch", () => {
	assert.equal(onJobBranch("nighttrace/pkg-glob" + String.fromCharCode(10), "pkg-glob"), true);
	assert.equal(onJobBranch("master", "pkg-glob"), false);
	assert.equal(onJobBranch("nighttrace/pkg-eslint", "pkg-glob"), false);
	assert.equal(onJobBranch("", "pkg-glob"), false);
});

test("the gate fix is committed before the guard reads the branch, and both come before the push", () => {
	const source = readFileSync(new URL("../src/agents/jobs.ts", import.meta.url), "utf8");
	const commit = source.indexOf("gate fix for");
	const guard = source.indexOf("stepGuard(target, job, card)", commit);
	const push = source.indexOf("stepPush(", commit);
	assert.ok(commit > 0, "the gate fix commit is in the source");
	assert.ok(guard > commit, "the guard comes after the commit");
	assert.ok(push > guard, "the push comes after the guard");
});