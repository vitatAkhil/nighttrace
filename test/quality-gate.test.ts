/**
 * Quality gate snapshots:
 *   - SonarQube's gate (new code) and NightTrace's overall check come from one analysis and one commit
 *   - a new analysis that arrives while NightTrace reads gives no snapshot, never a mixed one
 *   - SUCCESS only when both passed on the exact final commit; nothing is inferred
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdtempSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const { conditionText, gateVerdict, judge, overallMetric, readGateSnapshot, saveSnapshot } = await import("../dist/quality-gate.js");

const SHA = "c05fac91262750964948c95eb4db777b42c200b6";

/** A fake SonarCloud that answers from plain objects; the latest analysis can change between calls. */
function fakeSonar(opts: { analyses: string[]; gateStatus: string; conditions: object[]; measures: object[] }) {
	const calls: string[] = [];
	let analysisCalls = 0;
	const fetchFn = async (url: string) => {
		calls.push(url);
		let body: object;
		if (url.includes("/api/project_analyses/search")) {
			const id = opts.analyses[Math.min(analysisCalls, opts.analyses.length - 1)];
			analysisCalls++;
			body = { analyses: id ? [{ key: id, date: "2026-12-20T19:07:07+0000", revision: SHA }] : [] };
		} else if (url.includes("/api/qualitygates/project_status")) {
			body = { projectStatus: { status: opts.gateStatus, conditions: opts.conditions } };
		} else {
			body = { component: { key: "fake", measures: opts.measures } };
		}
		return { ok: true, status: 200, json: async () => body };
	};
	return { fetchFn: fetchFn as unknown as typeof fetch, calls };
}

/** The five conditions of SonarQube's default gate, as SonarCloud sends them. */
function sonarWay(duplicated: string): object[] {
	return [
		{ status: "OK", metricKey: "new_reliability_rating", comparator: "GT", errorThreshold: "1", actualValue: "1" },
		{ status: "OK", metricKey: "new_security_rating", comparator: "GT", errorThreshold: "1", actualValue: "1" },
		{ status: "OK", metricKey: "new_maintainability_rating", comparator: "GT", errorThreshold: "1", actualValue: "1" },
		{ status: Number(duplicated) > 3 ? "ERROR" : "OK", metricKey: "new_duplicated_lines_density", comparator: "GT", errorThreshold: "3", actualValue: duplicated },
		{ status: "OK", metricKey: "new_security_hotspots_reviewed", comparator: "LT", errorThreshold: "100", actualValue: "100.0" },
	];
}

function measures(reliability: string, security: string, duplicated: string): object[] {
	return [
		{ metric: "reliability_rating", value: reliability },
		{ metric: "security_rating", value: security },
		{ metric: "sqale_rating", value: "1.0" },
		{ metric: "duplicated_lines_density", value: duplicated },
		{ metric: "security_hotspots_reviewed", value: "100.0" },
	];
}

test("overallMetric and judge follow SonarQube's names and limits", () => {
	assert.equal(overallMetric("new_maintainability_rating"), "sqale_rating");
	assert.equal(overallMetric("new_duplicated_lines_density"), "duplicated_lines_density");
	assert.equal(overallMetric("new_coverage"), "coverage");
	assert.equal(judge("GT", 3, 25), "ERROR");
	assert.equal(judge("GT", 3, 3), "OK");
	assert.equal(judge("LT", 100, 100), "OK");
	assert.equal(judge("LT", 100, 50), "ERROR");
	assert.equal(judge("GT", 1, undefined), "NO_VALUE");
});

test("winston today: SonarQube's gate passes on new code, NightTrace's overall check fails", async () => {
	const { fetchFn } = fakeSonar({ analyses: ["A1"], gateStatus: "OK", conditions: sonarWay("0.0"), measures: measures("3.0", "3.0", "7.0") });
	const snap = await readGateSnapshot("vitatAkhil_winston", "", fetchFn, () => new Date("2026-12-21T06:00:00Z"));
	assert.ok(snap);
	assert.equal(snap.analysisId, "A1");
	assert.equal(snap.analysedSha, SHA);
	assert.equal(snap.analysedAt, "2026-12-20T19:07:07+0000");
	assert.equal(snap.collectedAt, "2026-12-21T06:00:00.000Z");
	assert.equal(snap.newCode.status, "OK");
	assert.equal(snap.newCode.source, "SonarQube quality gate");
	assert.equal(snap.overall.status, "ERROR");
	assert.equal(snap.overall.source, "NightTrace overall check");
	const failed = snap.overall.conditions.filter((c: { status: string }) => c.status === "ERROR").map(conditionText);
	assert.deepEqual(failed, ["overall reliability rating is C (limit A)", "overall security rating is C (limit A)", "overall duplicated lines % is 7 (limit 3)"]);
	assert.equal(gateVerdict(snap, SHA).verdict, "PARTIAL");
});

test("express today: new duplicated lines fail the gate, and the result is BLOCKED", async () => {
	const { fetchFn } = fakeSonar({ analyses: ["E1"], gateStatus: "ERROR", conditions: sonarWay("25.0"), measures: measures("3.0", "5.0", "2.1") });
	const snap = await readGateSnapshot("vitatAkhil_express", "", fetchFn);
	assert.equal(snap?.newCode.status, "ERROR");
	const { verdict, reason } = gateVerdict(snap, SHA);
	assert.equal(verdict, "BLOCKED");
	assert.ok(reason.includes("new duplicated lines % is 25 (limit 3)"), reason);
	assert.ok(reason.includes("overall security rating is E (limit A)"), reason);
});

test("SUCCESS only when both passed on the exact final commit", async () => {
	const { fetchFn } = fakeSonar({ analyses: ["C1"], gateStatus: "OK", conditions: sonarWay("0.0"), measures: measures("1.0", "1.0", "0.3") });
	const snap = await readGateSnapshot("vitatAkhil_nightcrew", "", fetchFn);
	assert.equal(gateVerdict(snap, SHA).verdict, "SUCCESS");
	const other = gateVerdict(snap, "1111111111111111111111111111111111111111");
	assert.equal(other.verdict, "BLOCKED");
	assert.ok(other.reason.includes("not the final commit 1111111"), other.reason);
	assert.equal(gateVerdict(snap, "").verdict, "BLOCKED");
	assert.equal(gateVerdict(undefined, SHA).verdict, "BLOCKED");
});

test("a new analysis while NightTrace reads gives no snapshot, never a mixed one", async () => {
	const { fetchFn } = fakeSonar({ analyses: ["OLD", "NEW"], gateStatus: "OK", conditions: sonarWay("0.0"), measures: measures("1.0", "1.0", "0.3") });
	assert.equal(await readGateSnapshot("vitatAkhil_winston", "", fetchFn), undefined);
});

test("no analysis, no gate conditions, or SonarQube down gives no snapshot", async () => {
	const none = fakeSonar({ analyses: [""], gateStatus: "OK", conditions: sonarWay("0.0"), measures: [] });
	assert.equal(await readGateSnapshot("k", "", none.fetchFn), undefined);
	const empty = fakeSonar({ analyses: ["A1"], gateStatus: "NONE", conditions: [], measures: [] });
	assert.equal(await readGateSnapshot("k", "", empty.fetchFn), undefined);
	const down = (async () => { throw new Error("could not connect"); }) as unknown as typeof fetch;
	assert.equal(await readGateSnapshot("k", "", down), undefined);
	const refused = (async () => ({ ok: false, status: 401, json: async () => ({}) })) as unknown as typeof fetch;
	assert.equal(await readGateSnapshot("k", "", refused), undefined);
});

test("the branch is asked by name and the gate by the analysis id", async () => {
	const { fetchFn, calls } = fakeSonar({ analyses: ["A1"], gateStatus: "OK", conditions: sonarWay("0.0"), measures: measures("1.0", "1.0", "0.3") });
	await readGateSnapshot("vitatAkhil_ws", "master", fetchFn);
	assert.equal(calls.length, 4);
	assert.ok(calls[0].includes("project=vitatAkhil_ws&branch=master"), calls[0]);
	assert.ok(calls[1].includes("project_status?analysisId=A1"), calls[1]);
	assert.ok(calls[2].includes("metricKeys=reliability_rating,security_rating,sqale_rating,duplicated_lines_density,security_hotspots_reviewed"), calls[2]);
});

test("saveSnapshot keeps the evidence as runs/<night>/gate-<name>.json", async () => {
	const { fetchFn } = fakeSonar({ analyses: ["A1"], gateStatus: "OK", conditions: sonarWay("0.0"), measures: measures("3.0", "3.0", "7.0") });
	const snap = await readGateSnapshot("vitatAkhil_winston", "", fetchFn);
	const nightDir = mkdtempSync(join(tmpdir(), "nighttrace-gate-"));
	const path = saveSnapshot(nightDir, "start", snap);
	assert.equal(path, join(nightDir, "gate-start.json"));
	const saved = JSON.parse(readFileSync(path, "utf8"));
	assert.equal(saved.analysisId, "A1");
	assert.equal(saved.analysedSha, SHA);
	assert.equal(saved.overall.conditions.length, 5);
	assert.equal(saved.newCode.source, "SonarQube quality gate");
});