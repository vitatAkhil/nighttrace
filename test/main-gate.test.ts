/**
 * The main-branch guard:
 *   - NightTrace merges only while main's quality gate is green on main's latest commit
 *   - when SonarQube has not analysed main's latest commit yet, it waits, then holds the merge
 *   - every snapshot it reads is kept as evidence in the night folder
 *   - the guard is off without SONAR_PROJECT_KEY, or with NIGHT_MAIN_GATE=off
 *   - every merge path asks the guard first
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

// Keep these tests away from the real runs/ folder and the real gh
const runsDir = mkdtempSync(join(tmpdir(), "nighttrace-main-gate-"));
process.env.NIGHTTRACE_RUNS_DIR = runsDir;
process.env.TARGET_REPO = "vitatAkhil/express";

const MAIN = "996971de9f54097039a95e7fe6bf3cff38948573";
const OLDER = "e8b2a3c700000000000000000000000000000000";
const fakeGh = join(runsDir, "fake-gh");
writeFileSync(fakeGh, `#!/bin/sh\necho ${MAIN}\n`);
chmodSync(fakeGh, 0o755);
process.env.GH_BIN = fakeGh;

const { holdReason, mainGateHold, mainHeadSha } = await import("../dist/main-gate.js");

/** A fake SonarCloud whose latest analysis of main moves through the given commits, one commit per snapshot read. */
function fakeSonar(commits: string[], gateStatus: string, duplicated: string): typeof fetch {
	let analysisCalls = 0;
	const fetchFn = async (url: string) => {
		let body: object;
		if (url.includes("/api/project_analyses/search")) {
			const sha = commits[Math.min(Math.floor(analysisCalls / 2), commits.length - 1)];
			analysisCalls++;
			body = { analyses: [{ key: `analysis-${sha.slice(0, 7)}`, date: "2026-12-21T06:00:00+0000", revision: sha }] };
		} else if (url.includes("/api/qualitygates/project_status")) {
			const status = Number(duplicated) > 3 ? "ERROR" : "OK";
			body = { projectStatus: { status: gateStatus, conditions: [{ status, metricKey: "new_duplicated_lines_density", comparator: "GT", errorThreshold: "3", actualValue: duplicated }] } };
		} else {
			body = { component: { key: "vitatAkhil_express", measures: [{ metric: "duplicated_lines_density", value: "2.0" }] } };
		}
		return { ok: true, status: 200, json: async () => body };
	};
	return fetchFn as unknown as typeof fetch;
}

function snap(sha: string, status: string) {
	const conditions = status === "OK" ? [] : [{ metric: "new_duplicated_lines_density", scope: "new", comparator: "GT", threshold: 3, actual: 25, status: "ERROR" }];
	return { analysedSha: sha, newCode: { status, conditions } };
}

test("holdReason: green on main's latest commit allows the merge; anything else holds it", () => {
	assert.equal(holdReason(snap(MAIN, "OK"), MAIN), undefined);
	assert.equal(holdReason(snap(MAIN, "OK"), ""), "GitHub did not give main's latest commit");
	assert.equal(holdReason(snap(OLDER, "OK"), MAIN), "SonarQube has not analysed main's latest commit 996971d yet");
	assert.equal(holdReason(undefined, MAIN), "SonarQube has not analysed main's latest commit 996971d yet");
	assert.equal(holdReason(snap(MAIN, "ERROR"), MAIN), "main's quality gate is red on 996971d: new duplicated lines % is 25 (limit 3)");
});

test("mainHeadSha asks GitHub for the default branch's latest commit", async () => {
	assert.equal(await mainHeadSha("vitatAkhil/express"), MAIN);
	assert.equal(await mainHeadSha(""), "");
});

test("the guard is off without SONAR_PROJECT_KEY or with NIGHT_MAIN_GATE=off", async () => {
	const night = mkdtempSync(join(runsDir, "night-"));
	delete process.env.SONAR_PROJECT_KEY;
	assert.equal(await mainGateHold(night, fakeSonar([MAIN], "ERROR", "25.0"), 0, 0), undefined);
	process.env.SONAR_PROJECT_KEY = "vitatAkhil_express";
	process.env.NIGHT_MAIN_GATE = "off";
	assert.equal(await mainGateHold(night, fakeSonar([MAIN], "ERROR", "25.0"), 0, 0), undefined);
	delete process.env.NIGHT_MAIN_GATE;
	assert.equal(await mainGateHold(night, fakeSonar([MAIN], "ERROR", "25.0"), 0, 0), undefined, "no hold unless the setting asks for it");
	process.env.NIGHT_MAIN_GATE = "hold";
	assert.ok(!existsSync(join(night, "gate-main-996971d.json")));
});

test("a red gate on main's latest commit holds the merge and keeps the evidence", async () => {
	process.env.SONAR_PROJECT_KEY = "vitatAkhil_express";
	const night = mkdtempSync(join(runsDir, "night-"));
	const reason = await mainGateHold(night, fakeSonar([MAIN], "ERROR", "25.0"), 0, 0);
	assert.equal(reason, "main's quality gate is red on 996971d: new duplicated lines % is 25 (limit 3)");
	const saved = JSON.parse(readFileSync(join(night, "gate-main-996971d.json"), "utf8"));
	assert.equal(saved.analysedSha, MAIN);
	assert.equal(saved.newCode.status, "ERROR");
	assert.ok(readFileSync(join(runsDir, "night-shift.log"), "utf8").includes("merge held: main's quality gate is red on 996971d"));
});

test("the guard waits until SonarQube has analysed main's latest commit, then allows a green merge", async () => {
	process.env.SONAR_PROJECT_KEY = "vitatAkhil_express";
	const night = mkdtempSync(join(runsDir, "night-"));
	const reason = await mainGateHold(night, fakeSonar([OLDER, OLDER, MAIN], "OK", "0.0"), 5000, 10);
	assert.equal(reason, undefined);
	assert.ok(existsSync(join(night, "gate-main-996971d.json")));
	assert.ok(readFileSync(join(runsDir, "night-shift.log"), "utf8").includes("main's quality gate is green on 996971d: merging is allowed"));
});

test("when SonarQube does not analyse main's latest commit in time, the merge is held", async () => {
	process.env.SONAR_PROJECT_KEY = "vitatAkhil_express";
	const night = mkdtempSync(join(runsDir, "night-"));
	const reason = await mainGateHold(night, fakeSonar([OLDER], "OK", "0.0"), 50, 10);
	assert.equal(reason, "SonarQube has not analysed main's latest commit 996971d yet");
	assert.ok(existsSync(join(night, "gate-main-e8b2a3c.json")), "the older snapshot is still kept as evidence");
});

test("every merge path asks the guard first", () => {
	const paths = [["src/agents/jobs.ts", "mainGateHold(nightDir, fetchFn)"], ["src/night.ts", "mainGateHold(nightDir, fetchFn)"], ["src/agents/reviewer.ts", "mainGateHold(nightDir)"]];
	for (const [file, call] of paths) {
		const text = readFileSync(file, "utf8");
		const guard = text.indexOf(call);
		assert.ok(guard !== -1 && guard < text.indexOf("mergeArgs("), `${file}: the guard must come before the merge`);
	}
});
