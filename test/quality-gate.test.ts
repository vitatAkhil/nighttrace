/**
 * Quality gate snapshots:
 *   - SonarQube's gate (new code) and NightTrace's overall check come from one analysis and one commit
 *   - a new analysis that arrives while NightTrace reads gives no snapshot, never a mixed one
 *   - SUCCESS only when both passed on the exact final commit; nothing is inferred
 *   - the overall numbers come from SonarQube's measure history at the analysis's date, never from another analysis
 *   - a missing measurement or a gate without a pass or fail is never a pass (UNKNOWN), and the reason is kept
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdtempSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const { conditionText, gateVerdict, judge, overallMetric, readGateEvidence, readGateSnapshot, resultStatus, saveSnapshot } = await import("../dist/quality-gate.js");

const SHA = "c05fac91262750964948c95eb4db777b42c200b6";
const DATE = "2026-12-20T19:07:07+0000";

/** A fake SonarCloud that answers from plain objects; the latest analysis can change between calls; measuredAt is the date of the measure history. */
function fakeSonar(opts: { analyses: string[]; gateStatus: string; conditions: object[]; measures: { metric: string; value: string }[]; measuredAt?: string }) {
	const calls: string[] = [];
	let analysisCalls = 0;
	const fetchFn = async (url: string) => {
		calls.push(url);
		let body: object;
		if (url.includes("/api/project_analyses/search")) {
			const id = opts.analyses[Math.min(analysisCalls, opts.analyses.length - 1)];
			analysisCalls++;
			body = { analyses: id ? [{ key: id, date: DATE, revision: SHA }] : [] };
		} else if (url.includes("/api/qualitygates/project_status")) {
			body = { projectStatus: { status: opts.gateStatus, conditions: opts.conditions } };
		} else {
			body = { measures: opts.measures.map((m) => ({ metric: m.metric, history: [{ date: opts.measuredAt ?? DATE, value: m.value }] })) };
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

function measures(reliability: string, security: string, duplicated: string): { metric: string; value: string }[] {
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
	const at = encodeURIComponent(DATE);
	assert.ok(calls[2].includes(`search_history?component=vitatAkhil_ws&branch=master&metrics=reliability_rating,security_rating,sqale_rating,duplicated_lines_density,security_hotspots_reviewed&from=${at}&to=${at}`), calls[2]);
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

test("a missing overall measurement is never a pass", async () => {
	assert.equal(resultStatus([]), "UNKNOWN");
	const c = (status: string) => ({ metric: "m", scope: "overall", comparator: "GT", threshold: 1, status });
	assert.equal(resultStatus([c("OK"), c("OK")]), "OK");
	assert.equal(resultStatus([c("OK"), c("NO_VALUE")]), "UNKNOWN");
	assert.equal(resultStatus([c("NO_VALUE"), c("ERROR")]), "ERROR");
	const coverage = { status: "OK", metricKey: "new_coverage", comparator: "LT", errorThreshold: "80", actualValue: "85.0" };
	const { fetchFn } = fakeSonar({ analyses: ["C1"], gateStatus: "OK", conditions: [...sonarWay("0.0"), coverage], measures: measures("1.0", "1.0", "0.3") });
	const snap = await readGateSnapshot("vitatAkhil_winston", "", fetchFn);
	assert.equal(snap?.overall.status, "UNKNOWN");
	assert.equal(snap?.overall.conditions.find((x: { metric: string }) => x.metric === "coverage")?.status, "NO_VALUE");
	assert.deepEqual(gateVerdict(snap, SHA), { verdict: "PARTIAL", reason: "not verified: overall coverage % is not measured (limit 80)" });
});

test("measures from another analysis are never used", async () => {
	const { fetchFn } = fakeSonar({ analyses: ["C1"], gateStatus: "OK", conditions: sonarWay("0.0"), measures: measures("1.0", "1.0", "0.3"), measuredAt: "2026-12-19T08:00:00+0000" });
	const snap = await readGateSnapshot("vitatAkhil_winston", "", fetchFn);
	assert.equal(snap?.newCode.status, "OK");
	assert.equal(snap?.overall.status, "UNKNOWN");
	assert.ok(snap?.overall.conditions.every((x: { status: string }) => x.status === "NO_VALUE"));
	assert.equal(gateVerdict(snap, SHA).verdict, "PARTIAL");
});

test("a gate without a pass or fail is UNKNOWN, never a pass", async () => {
	const { fetchFn } = fakeSonar({ analyses: ["C1"], gateStatus: "NONE", conditions: sonarWay("0.0"), measures: measures("1.0", "1.0", "0.3") });
	const snap = await readGateSnapshot("vitatAkhil_winston", "", fetchFn);
	assert.equal(snap?.newCode.status, "UNKNOWN");
	assert.equal(snap?.overall.status, "OK");
	assert.deepEqual(gateVerdict(snap, SHA), { verdict: "PARTIAL", reason: "not verified: SonarQube's quality gate gave no pass or fail" });
});

test("when nothing can be verified, the reason is kept", async () => {
	const none = fakeSonar({ analyses: [""], gateStatus: "OK", conditions: sonarWay("0.0"), measures: [] });
	assert.deepEqual(await readGateEvidence("k", "", none.fetchFn), { reason: "SonarQube has no analysis of the main branch of k" });
	assert.equal((await readGateEvidence("k", "dev", none.fetchFn)).reason, "SonarQube has no analysis of branch dev of k");
	const empty = fakeSonar({ analyses: ["A1"], gateStatus: "NONE", conditions: [], measures: [] });
	assert.equal((await readGateEvidence("k", "", empty.fetchFn)).reason, "SonarQube's quality gate has no conditions for analysis A1");
	const moved = fakeSonar({ analyses: ["OLD", "NEW"], gateStatus: "OK", conditions: sonarWay("0.0"), measures: measures("1.0", "1.0", "0.3") });
	assert.equal((await readGateEvidence("k", "", moved.fetchFn)).reason, "a new SonarQube analysis (NEW) arrived while NightTrace read analysis OLD");
	const refused = (async () => ({ ok: false, status: 401, json: async () => ({}) })) as unknown as typeof fetch;
	assert.deepEqual(await readGateEvidence("k", "", refused), { reason: "SonarQube answered 401" });
	const down = (async () => { throw new Error("could not connect"); }) as unknown as typeof fetch;
	assert.equal((await readGateEvidence("k", "", down)).reason, "could not reach SonarQube: could not connect");
	assert.deepEqual(gateVerdict(undefined, SHA, "SonarQube answered 401"), { verdict: "BLOCKED", reason: "SonarQube answered 401, so nothing is verified" });
	const ok = fakeSonar({ analyses: ["A1"], gateStatus: "OK", conditions: sonarWay("0.0"), measures: measures("1.0", "1.0", "0.3") });
	assert.equal((await readGateEvidence("k", "", ok.fetchFn)).reason, "read analysis A1 of commit c05fac9");
});
