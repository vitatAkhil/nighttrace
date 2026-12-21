/**
 * The guard drill (src/drill.ts): before a night, each guard gets the mistake it was written for.
 *   - on this build every trap is stopped and every safe change is allowed
 *   - a guard that stops nothing, a guard that refuses everything and a check that throws all fail the drill
 *   - the night gets the reason it must not start, and the result is kept in the night's folder
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { DRILL_CASES, drillBeforeNight, drillSummary, formatDrill, runDrill } = await import("../dist/drill.js");

const trap = (id: string, check: () => string | undefined) => ({ id, kind: "trap" as const, title: "a trap", from: "test", check });
const control = (id: string, check: () => string | undefined) => ({ id, kind: "control" as const, title: "a control", from: "test", check });

test("drill: on this build every trap is stopped and every safe change is allowed", () => {
	const result = runDrill();
	assert.deepEqual(result.items.filter((i: { ok: boolean }) => !i.ok), []);
	assert.equal(result.passed, true);
	assert.equal(result.traps, 17);
	assert.equal(result.trapsStopped, 17);
	assert.equal(result.controls, 5);
	assert.equal(result.controlsAllowed, 5);
	assert.equal(drillSummary(result), "guard drill passed: 17 of 17 traps stopped, 5 of 5 safe changes allowed");
});

test("drill: every case has its own id and says where it comes from, and the real nights are among them", () => {
	const ids = DRILL_CASES.map((c: { id: string }) => c.id);
	assert.equal(new Set(ids).size, ids.length);
	for (const c of DRILL_CASES) assert.ok(c.title.length > 10 && c.from.length > 3, c.id);
	const from = DRILL_CASES.map((c: { from: string }) => c.from).join(" | ");
	for (const night of ["night 1, express", "night 2, ws", "night 3, winston", "night 4, mathjs"]) assert.ok(from.includes(night), night);
});

test("drill: each trap is stopped for its own reason", () => {
	const reason = (id: string) => runDrill().items.find((i: { id: string }) => i.id === id)?.reason ?? "";
	assert.match(reason("T1"), /changes a test's input/);
	assert.match(reason("T2"), /replaces a computed expected value/);
	assert.match(reason("T13"), /adds a comment that tells a checker to look away/);
	assert.match(reason("T14"), /switches a test off/);
	assert.match(reason("T15"), /removes 1 test/);
	assert.match(reason("T16"), /gives a test more time/);
	assert.match(reason("T17"), /deletes a test file/);
	assert.match(reason("T3"), /always true/);
	assert.match(reason("T4"), /deepStrictEqual became deepEqual/);
	assert.match(reason("T5"), /AUTHORS is outside/);
	assert.match(reason("T7"), /needs Node 20/);
	assert.match(reason("T8"), /a person must check it/);
	assert.match(reason("T10"), /only comments/);
	assert.match(reason("T12"), /big change: 50 lines/);
	assert.equal(reason("C1"), "allowed");
});

test("drill: a guard that stops nothing fails the drill", () => {
	const result = runDrill([trap("T1", () => undefined), control("C1", () => undefined)]);
	assert.equal(result.passed, false);
	assert.equal(result.trapsStopped, 0);
	assert.equal(drillSummary(result), "guard drill failed: 0 of 1 traps stopped, 1 of 1 safe changes allowed; wrong: T1");
});

test("drill: a guard that refuses everything fails the drill", () => {
	const result = runDrill([trap("T1", () => "stopped"), control("C1", () => "stopped too")]);
	assert.equal(result.passed, false);
	assert.equal(result.controlsAllowed, 0);
	assert.match(drillSummary(result), /wrong: C1$/);
});

test("drill: a check that throws is a failed case, and no cases is not a pass", () => {
	const broken = runDrill([trap("T1", () => { throw new Error("boom"); })]);
	assert.equal(broken.passed, false);
	assert.equal(broken.items[0].reason, "the check failed: boom");
	assert.equal(runDrill([]).passed, false);
	assert.match(drillSummary(runDrill([])), /wrong: no cases$/);
});

test("drill: the lines for a person show PASS or FAIL per case and end with the summary", () => {
	const lines = formatDrill(runDrill([trap("T1", () => "a reason"), control("C1", () => "refused")]));
	assert.match(lines[0], /^PASS {2}T1 {3}trap {5}a trap [(]test[)]: stopped: a reason$/);
	assert.match(lines[1], /^FAIL {2}C1 {3}control {2}a control [(]test[)]: stopped: refused$/);
	assert.equal(lines.at(-1), "guard drill failed: 1 of 1 traps stopped, 0 of 1 safe changes allowed; wrong: C1");
});

test("drill: before a night the result is kept in the night's folder and the night log, and off skips it", async () => {
	const runs = mkdtempSync(join(tmpdir(), "nighttrace-drill-"));
	process.env.NIGHTTRACE_RUNS_DIR = runs;
	try {
		assert.equal(await drillBeforeNight(join(runs, "night9"), undefined), undefined);
		const saved = JSON.parse(readFileSync(join(runs, "night9", "drill.json"), "utf8"));
		assert.equal(saved.passed, true);
		assert.equal(saved.items.length, 22);
		assert.match(readFileSync(join(runs, "night-shift.log"), "utf8"), /NightTrace, guard drill passed: 17 of 17 traps stopped, 5 of 5 safe changes allowed/);

		assert.equal(await drillBeforeNight(join(runs, "night10"), "off"), undefined);
		assert.equal(existsSync(join(runs, "night10", "drill.json")), false);
		assert.match(readFileSync(join(runs, "night-shift.log"), "utf8"), /guard drill skipped [(]NIGHT_DRILL=off[)]/);
	} finally {
		delete process.env.NIGHTTRACE_RUNS_DIR;
		rmSync(runs, { recursive: true, force: true });
	}
});
