/**
 * Package update titles and the morning issue on a fork with Issues turned off:
 *   - a package that is not installed yet gets its version from package.json, so its title and risk are right
 *   - a package update title never has an empty "from"
 *   - when Issues are turned off on the fork, the morning issue is skipped with a calm log line
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

// Keep these tests away from the real runs/ folder, the real npm and the real gh
const runsDir = join(tmpdir(), `nighttrace-titles-${Date.now()}-${Math.random().toString(36).slice(2)}`);
mkdirSync(runsDir, { recursive: true });
process.env.NIGHTTRACE_RUNS_DIR = runsDir;

const { declaredVersion, getOutdatedPackages } = await import("../dist/agents/scout.js");
const { packageTitle } = await import("../dist/agents/lead.js");
const { postMorningIssue } = await import("../dist/morning.js");

function fakeTool(name: string, body: string): string {
	const path = join(runsDir, name);
	writeFileSync(path, `#!/bin/sh\n${body}\n`);
	chmodSync(path, 0o755);
	return path;
}

test("declaredVersion reads the plain version from a package.json range", () => {
	assert.equal(declaredVersion("^3.2.6"), "3.2.6");
	assert.equal(declaredVersion("~1.0.0"), "1.0.0");
	assert.equal(declaredVersion("2.5.0"), "2.5.0");
	assert.equal(declaredVersion(">=1.0.0 <2.0.0"), "");
	assert.equal(declaredVersion("latest"), "");
	assert.equal(declaredVersion("github:owner/repo"), "");
	assert.equal(declaredVersion(undefined), "");
});

test("packageTitle never has an empty from", () => {
	assert.equal(packageTitle({ name: "colors", current: "1.6.0", latest: "1.6.1" }), "Update colors from 1.6.0 to 1.6.1");
	assert.equal(packageTitle({ name: "async", current: "", latest: "3.2.6" }), "Update async to 3.2.6");
});

test("a package that is not installed yet gets its version from package.json", async () => {
	const target = join(runsDir, "target");
	mkdirSync(target, { recursive: true });
	writeFileSync(join(target, "package.json"), JSON.stringify({ dependencies: { async: "^3.2.6", leftpad: "^1.0.0" }, devDependencies: { mocha: "^9.0.0" } }));
	const outdated = { async: { wanted: "3.2.6", latest: "3.2.6" }, leftpad: { current: "1.0.0", wanted: "1.0.0", latest: "2.0.0" }, mocha: { wanted: "9.2.2", latest: "11.0.0" } };
	writeFileSync(join(runsDir, "outdated.json"), JSON.stringify(outdated));
	process.env.NPM_BIN = fakeTool("fake-npm", `cat '${join(runsDir, "outdated.json")}'\nexit 1`);
	try {
		const packages = await getOutdatedPackages(target);
		const byName = new Map(packages.map((p: { name: string }) => [p.name, p]));
		assert.equal(byName.get("async")?.current, "3.2.6", "not installed: the version package.json asks for");
		assert.equal(byName.get("async")?.risk, "low", "3.2.6 to 3.2.6 is not a major update");
		assert.equal(byName.get("leftpad")?.current, "1.0.0", "installed: the version npm reports");
		assert.equal(byName.get("leftpad")?.risk, "high");
		assert.equal(byName.get("mocha")?.current, "9.0.0");
		assert.equal(byName.get("mocha")?.risk, "medium");
	} finally {
		delete process.env.NPM_BIN;
	}
});

test("morning issue: a fork with Issues turned off is skipped with a calm log line", async () => {
	process.env.NIGHT_REPORT_ISSUE = "on";
	process.env.TARGET_REPO = "vitatAkhil/winston";
	process.env.GH_BIN = fakeTool("fake-gh-off", `echo "GraphQL: the 'vitatAkhil/winston' repository has disabled issues (createIssue)" >&2\nexit 1`);
	const night = join(runsDir, "night4");
	mkdirSync(night, { recursive: true });
	try {
		const result = await postMorningIssue(night, "# Morning Report");
		assert.equal(result.posted, false);
		assert.equal(result.reason, "Issues are turned off on vitatAkhil/winston");
		const log = readFileSync(join(runsDir, "night-shift.log"), "utf8");
		assert.ok(log.includes("Issues are turned off on vitatAkhil/winston, so the morning report stays in the runs folder (night4/morning-report.md)"));
		assert.ok(!log.includes("Could not open the morning issue"));
	} finally {
		delete process.env.NIGHT_REPORT_ISSUE;
		delete process.env.TARGET_REPO;
		delete process.env.GH_BIN;
	}
});

test("morning issue: any other gh failure is still reported", async () => {
	process.env.NIGHT_REPORT_ISSUE = "on";
	process.env.TARGET_REPO = "vitatAkhil/winston";
	process.env.GH_BIN = fakeTool("fake-gh-down", `echo "could not connect to api.github.com" >&2\nexit 1`);
	const night = join(runsDir, "night5");
	mkdirSync(night, { recursive: true });
	try {
		const result = await postMorningIssue(night, "# Morning Report");
		assert.equal(result.posted, false);
		assert.equal(result.reason, "gh issue create failed: could not connect to api.github.com");
		const log = readFileSync(join(runsDir, "night-shift.log"), "utf8");
		assert.ok(log.includes("Could not open the morning issue: gh issue create failed: could not connect to api.github.com"));
	} finally {
		delete process.env.NIGHT_REPORT_ISSUE;
		delete process.env.TARGET_REPO;
		delete process.env.GH_BIN;
	}
});