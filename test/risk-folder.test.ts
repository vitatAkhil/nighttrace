/**
 * The Lead's risk scores must read the target repository, not NightTrace's own folder.
 * They were given ".", the folder the night runs from, so "do the tests mention this file" and "how long is
 * this file" were never asked of the repository the job is for.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { riskDir, scoreSonarIssue } from "../dist/agents/lead.js";

const ISSUE: any = { key: "k1", severity: "MAJOR", type: "BUG", message: "m", file: "lib/big.js" };

test("the scores read the night's target folder", () => {
	assert.equal(riskDir("/home/me/mathjs"), "/home/me/mathjs");
});

test("without a target in the state the scores fall back to the current folder", () => {
	assert.equal(riskDir(undefined), ".");
	assert.equal(riskDir("  "), ".");
});

test("a long file raises the score and a test that names the file lowers it", () => {
	const empty = mkdtempSync(join(tmpdir(), "risk-empty-"));
	assert.equal(scoreSonarIssue(ISSUE, empty), 40);

	const repo = mkdtempSync(join(tmpdir(), "risk-repo-"));
	mkdirSync(join(repo, "lib"));
	mkdirSync(join(repo, "test"));
	writeFileSync(join(repo, "lib", "big.js"), ("x" + String.fromCharCode(10)).repeat(600));
	assert.equal(scoreSonarIssue(ISSUE, repo), 50);
	writeFileSync(join(repo, "test", "big.test.js"), "require('../lib/big.js')");
	assert.equal(scoreSonarIssue(ISSUE, repo), 45);
});