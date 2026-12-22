/**
 * One whole round of the Reviewer with a stand-in for gh: pull request 1's diff cannot be read, 2 and 3 only add a comment.
 *   - 1 waits for the next round: it is not closed and not marked as reviewed
 *   - 2 is saved as reviewed before the Reviewer looks at 3, so a night that is stopped between them does not repeat it
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "reviewer-round-"));
process.env.NIGHTTRACE_RUNS_DIR = dir;
process.env.TARGET_REPO = "vitatAkhil/ws";
process.env.GH_BIN = join(dir, "gh");
const { reviewOpenPrs } = await import("../dist/agents/reviewer.js");

const lines = (...all: string[]) => all.join(String.fromCharCode(10));
const read = (name: string) => readFileSync(join(dir, name), "utf8");

test("a pull request whose diff cannot be read waits, and each review is saved at once", async () => {
	const prs = [1, 2, 3].map((number) => ({ number, headRefName: `nighttrace/job-${number}`, headRefOid: "a".repeat(40), title: `job ${number}`, isDraft: true }));
	writeFileSync(join(dir, "prs.json"), JSON.stringify(prs));
	writeFileSync(join(dir, "diff.txt"), lines("diff --git a/lib/a.js b/lib/a.js", "--- a/lib/a.js", "+++ b/lib/a.js", "@@ -1,0 +1 @@", "+// a comment", ""));
	writeFileSync(join(dir, "gh"), lines(
		"#!/bin/sh",
		`cd "${dir}" && echo "$1 $2 $3" >> calls.txt`,
		'case "$2 $3" in',
		'"list --repo") cat prs.json ;;',
		'"diff 1") exit 1 ;;',
		'"diff 2" | "diff 3") cat diff.txt ;;',
		'"view 3") cp reviews.json between.json ;;',
		"esac",
	));
	chmodSync(join(dir, "gh"), 0o755);

	assert.deepEqual(await reviewOpenPrs(dir, dir), { merged: 0, closed: 2, kept: 0 });
	assert.deepEqual(JSON.parse(read("between.json")), { 2: "close" });
	assert.deepEqual(JSON.parse(read("reviews.json")), { 2: "close", 3: "close" });
	assert.ok(read("calls.txt").includes("pr close 2"));
	assert.ok(!read("calls.txt").includes("pr close 1"));
	assert.ok(read("night-shift.log").includes("PR #1: could not read its diff (gh exit code 1); it waits for the next round"));
});