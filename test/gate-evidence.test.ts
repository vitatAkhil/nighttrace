/**
 * The night's quality gate evidence for main:
 *   - at the start and the end of a night NightTrace keeps SonarQube's snapshot and the result for main's latest commit
 *   - the start is kept once, so a restart does not replace it
 *   - SUCCESS only when new code and overall code both passed on exactly that commit; otherwise PARTIAL or BLOCKED
 *   - the Morning Brief and the morning report show only this saved evidence
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

// Keep these tests away from the real runs/ folder and the real gh
const runsDir = mkdtempSync(join(tmpdir(), "nighttrace-gate-evidence-"));
process.env.NIGHTTRACE_RUNS_DIR = runsDir;
process.env.TARGET_REPO = "vitatAkhil/winston";
process.env.SONAR_PROJECT_KEY = "vitatAkhil_winston";

const MAIN = "c05fac91262750964948c95eb4db777b42c200b6";
const OLDER = "e8b2a3c700000000000000000000000000000000";
const fakeGh = join(runsDir, "fake-gh");
writeFileSync(fakeGh, `#!/bin/sh\necho ${MAIN}\n`);
chmodSync(fakeGh, 0o755);
process.env.GH_BIN = fakeGh;

const { gateEvidenceLines, mainGateHold, readGateResult, saveMainEvidence } = await import("../dist/main-gate.js");
const { buildBrief } = await import("../dist/brief.js");
const { briefLines } = await import("../dist/brief-lines.js");

/** A fake SonarCloud: main's latest analysis is the given commit; the overall reliability rating decides the overall check. */
function fakeSonar(sha: string, reliability: string): typeof fetch {
	const fetchFn = async (url: string) => {
		let body: object;
		if (url.includes("/api/project_analyses/search")) {
			body = { analyses: [{ key: `analysis-${sha.slice(0, 7)}`, date: "2026-12-21T06:00:00+0000", revision: sha }] };
		} else if (url.includes("/api/qualitygates/project_status")) {
			body = { projectStatus: { status: "OK", conditions: [{ status: "OK", metricKey: "new_reliability_rating", comparator: "GT", errorThreshold: "1", actualValue: "1" }] } };
		} else {
			body = { measures: [{ metric: "reliability_rating", history: [{ date: "2026-12-21T06:00:00+0000", value: reliability }] }] };
		}
		return { ok: true, status: 200, json: async () => body };
	};
	return fetchFn as unknown as typeof fetch;
}

test("the start of the night keeps main's gate once, so a restart does not replace it", async () => {
	const night = mkdtempSync(join(runsDir, "night-"));
	const first = await saveMainEvidence(night, "start", fakeSonar(MAIN, "3.0"), 0, 0);
	assert.equal(first?.verdict, "PARTIAL");
	assert.equal(first?.newCode, "OK");
	assert.equal(first?.overall, "ERROR");
	assert.equal(first?.analysisId, "analysis-c05fac9");
	assert.ok(existsSync(join(night, "gate-start.json")));
	const again = await saveMainEvidence(night, "start", fakeSonar(MAIN, "1.0"), 0, 0);
	assert.equal(again?.verdict, "PARTIAL", "a restart keeps the first start result");
	assert.equal(readGateResult(night, "start")?.verdict, "PARTIAL");
});

test("the end of the night: SUCCESS only when both passed on main's latest commit", async () => {
	const night = mkdtempSync(join(runsDir, "night-"));
	const clean = await saveMainEvidence(night, "end", fakeSonar(MAIN, "1.0"), 0, 0);
	assert.equal(clean?.verdict, "SUCCESS");
	assert.equal(clean?.mainSha, MAIN);
	const late = await saveMainEvidence(night, "end", fakeSonar(OLDER, "1.0"), 30, 10);
	assert.equal(late?.verdict, "BLOCKED");
	assert.equal(late?.reason, "SonarQube analysed e8b2a3c, not the final commit c05fac9");
	assert.equal(late?.newCode, "UNKNOWN");
	assert.equal(late?.analysisId, "");
	assert.equal(readGateResult(night, "end")?.verdict, "BLOCKED", "the end result is the latest one");
	assert.ok(readFileSync(join(runsDir, "night-shift.log"), "utf8").includes("quality gate on main at the end of the night: BLOCKED"));
});

test("no evidence without SONAR_PROJECT_KEY", async () => {
	const night = mkdtempSync(join(runsDir, "night-"));
	delete process.env.SONAR_PROJECT_KEY;
	assert.equal(await saveMainEvidence(night, "end", fakeSonar(MAIN, "1.0"), 0, 0), undefined);
	process.env.SONAR_PROJECT_KEY = "vitatAkhil_winston";
	assert.ok(!existsSync(join(night, "gate-end-result.json")));
	assert.deepEqual(gateEvidenceLines(night), []);
});


test("the morning report and the Morning Brief show the saved result for main", async () => {
	const night = mkdtempSync(join(runsDir, "night-"));
	await saveMainEvidence(night, "start", fakeSonar(MAIN, "3.0"), 0, 0);
	await saveMainEvidence(night, "end", fakeSonar(MAIN, "3.0"), 0, 0);
	const report = gateEvidenceLines(night).join("\n");
	assert.ok(report.includes("## Quality gate on main"));
	assert.ok(report.includes("- End of the night: **PARTIAL** on commit c05fac9, SonarQube analysis analysis-c05fac9"));
	assert.ok(report.includes("- End, new code (SonarQube quality gate): Passed"));
	assert.ok(report.includes("- End, overall code (NightTrace overall check: the same limits on the whole code): Failed"));
	assert.ok(report.includes("- End, why: failed: overall reliability rating is C (limit A)"));
	const brief = buildBrief(night, [], []);
	const line = briefLines(brief).find((l: { parts: { text: string }[] }) => l.parts[0].text === "Quality gate on main: ");
	assert.ok(line, "the brief has the main gate line");
	assert.equal(line.parts[1].text, "PARTIAL");
	assert.equal(line.note, "(new code Passed, overall check Failed, commit c05fac9)");
	assert.equal(line.tone, "warn");
});

test("the night keeps main's evidence at its start, before the rounds, and at its end, before the report", () => {
	const night = readFileSync("src/night.ts", "utf8");
	const start = night.indexOf('saveMainEvidence(nightDir, "start")');
	const end = night.indexOf('saveMainEvidence(nightDir, "end")');
	assert.ok(start !== -1 && start < night.indexOf("while (nowInTz() < effectiveLastJob)"), "start evidence before the rounds");
	assert.ok(end !== -1 && end < night.indexOf("Writing morning report at"), "end evidence before the morning report");
	assert.ok(readFileSync("src/agents/report.ts", "utf8").includes("lines.push(...gateEvidenceLines(nightDir));"));
});

test("when SonarQube cannot be read, the evidence and the guard keep the reason", async () => {
	const night = mkdtempSync(join(runsDir, "night-"));
	const refused = (async () => ({ ok: false, status: 401, json: async () => ({}) })) as unknown as typeof fetch;
	const result = await saveMainEvidence(night, "end", refused, 0, 0);
	assert.equal(result?.verdict, "BLOCKED");
	assert.equal(result?.reason, "SonarQube answered 401, so nothing is verified");
	assert.equal(result?.overall, "UNKNOWN");
	assert.ok(!existsSync(join(night, "gate-end.json")), "no snapshot is saved when none was read");
	process.env.NIGHT_MAIN_GATE = "hold";
	assert.equal(await mainGateHold(night, refused, 0, 0), "SonarQube has not analysed main's latest commit c05fac9 yet (SonarQube answered 401)");
	delete process.env.NIGHT_MAIN_GATE;
});
