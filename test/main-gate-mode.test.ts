/**
 * The guard on main's gate held every merge while main was red. On a fork whose main was red before the night
 * started (mathjs, night 6), that meant 22 tested fixes and no merge. The hold is now a setting:
 * by default the pull request's own gate decides, and NIGHT_MAIN_GATE=hold brings the hold back.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const runsDir = mkdtempSync(join(tmpdir(), "main-gate-mode-"));
process.env.NIGHTTRACE_RUNS_DIR = runsDir;
const { mainGateHold, mainGateMode } = await import("../dist/main-gate.js");

const noNetwork = (async () => { throw new Error("the guard must not ask SonarQube here"); }) as unknown as typeof fetch;

test("the hold is on only when the setting says hold", () => {
	assert.equal(mainGateMode("hold"), "hold");
	assert.equal(mainGateMode(" HOLD "), "hold");
	assert.equal(mainGateMode(undefined), "pr");
	assert.equal(mainGateMode(""), "pr");
	assert.equal(mainGateMode("off"), "pr");
	assert.equal(mainGateMode("on"), "pr");
});

test("by default the guard does not hold a merge and does not ask SonarQube about main", async () => {
	process.env.SONAR_PROJECT_KEY = "vitatAkhil_mathjs";
	delete process.env.NIGHT_MAIN_GATE;
	const night = mkdtempSync(join(runsDir, "night-"));
	assert.equal(await mainGateHold(night, noNetwork, 0, 0), undefined);
	delete process.env.SONAR_PROJECT_KEY;
});
