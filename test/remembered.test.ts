/**
 * Give-ups remembered across nights (src/remembered.ts).
 *   - a give-up with a lasting reason on the same target is remembered; another target, another reason or this night is not
 *   - a candidate is left out only when its id and its title are the same, so a newer version is tried again
 *   - the Lead leaves such a job out, writes remembered.json and says so in the night log
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { LASTING, dropRemembered, lastingReason, rememberOn, rememberedGiveUps } = await import("../dist/remembered.js");

/** A runs folder with one night: its target and its job cards. */
function addNight(runs: string, night: string, target: string, cards: object[]): string {
	const dir = join(runs, night);
	mkdirSync(join(dir, "jobs"), { recursive: true });
	writeFileSync(join(dir, "state.json"), JSON.stringify({ target }));
	cards.forEach((card, i) => writeFileSync(join(dir, "jobs", `job-${i}.job.json`), JSON.stringify(card)));
	writeFileSync(join(dir, "jobs", "job-0.md"), "## not a card");
	return dir;
}

const c8 = { id: "pkg-c8", title: "Update c8 from 10.1.3 to 12.0.0", status: "gave-up", gaveUpReason: "gave-up: c8@12.0.0 needs Node 20+, but the project supports Node 18" };

test("remembered: only lasting reasons count", () => {
	for (const reason of ["tests fail", "max rounds reached", "guard: it makes an assertion weaker", "no change", "gave-up: quality gate (second check)", c8.gaveUpReason]) {
		assert.equal(lastingReason(reason), true, reason);
	}
	for (const reason of ["gave-up: npm install failed", "target not clean", "push: rejected", "", undefined]) {
		assert.equal(lastingReason(reason), false, String(reason));
	}
	assert.equal(LASTING.length, 6);
	assert.equal(rememberOn("off"), false);
	assert.equal(rememberOn("on"), true);
	assert.equal(rememberOn(undefined), true);
});

test("remembered: give-ups of earlier nights on the same target, not of this night, another target or a passing reason", () => {
	const runs = mkdtempSync(join(tmpdir(), "nighttrace-remember-"));
	try {
		addNight(runs, "night3", "/repos/other", [{ ...c8, id: "pkg-other" }]);
		addNight(runs, "night4", "/repos/mathjs", [
			c8,
			{ id: "sonar-1", title: "Fix SonarQube issue", status: "gave-up", gaveUpReason: "tests fail" },
			{ id: "pkg-del", title: "Update del from 8.0.1 to 9.0.1", status: "gave-up", gaveUpReason: "gave-up: npm install failed" },
			{ id: "sonar-2", title: "Fix another", status: "merged" },
		]);
		writeFileSync(join(runs, "night4", "jobs", "broken.job.json"), "{ not json");
		const now = addNight(runs, "night5", "/repos/mathjs", [{ id: "sonar-9", title: "Fix nine", status: "gave-up", gaveUpReason: "tests fail" }]);
		writeFileSync(join(runs, "night-shift.log"), "a log, not a night");

		const found = rememberedGiveUps(now, "/repos/mathjs");
		assert.deepEqual([...found.keys()].sort((a, b) => a.localeCompare(b)), ["pkg-c8", "sonar-1"]);
		assert.deepEqual(found.get("pkg-c8"), { night: "night4", title: c8.title, reason: c8.gaveUpReason });
		assert.equal(rememberedGiveUps(now, undefined).size, 0);
		assert.equal(rememberedGiveUps(join(runs, "missing", "night1"), "/repos/mathjs").size, 0);
	} finally {
		rmSync(runs, { recursive: true, force: true });
	}
});

test("remembered: a candidate is left out only with the same id and the same title", () => {
	const remembered = new Map([["pkg-c8", { night: "night4", title: c8.title, reason: c8.gaveUpReason }]]);
	const same = { id: "pkg-c8", title: c8.title, riskScore: 10 };
	const newer = { id: "pkg-c8", title: "Update c8 from 10.1.3 to 12.1.0", riskScore: 10 };
	const other = { id: "sonar-7", title: "Fix seven", riskScore: 5 };
	const { kept, dropped } = dropRemembered([same, newer, other], remembered);
	assert.deepEqual(kept, [newer, other]);
	assert.deepEqual(dropped, [{ ...same, night: "night4", reason: c8.gaveUpReason }]);
	assert.deepEqual(dropRemembered([same], new Map()), { kept: [same], dropped: [] });
});

test("remembered: the Lead leaves out a job an earlier night gave up on, writes remembered.json and says so in the night log", async () => {
	const runs = mkdtempSync(join(tmpdir(), "nighttrace-remember-"));
	process.env.NIGHTTRACE_RUNS_DIR = runs;
	try {
		addNight(runs, "night4", "/repos/t", [{ id: "pkg-pkg-1", title: "Update pkg-1 from 1.0.0 to 1.1.0", status: "gave-up", gaveUpReason: "tests fail" }]);
		const night = join(runs, "night5");
		mkdirSync(night, { recursive: true });
		writeFileSync(join(night, "state.json"), JSON.stringify({ step: "scout", target: "/repos/t" }));
		const pkg = (name: string, current: string, latest: string) => ({ name, current, wanted: latest, latest, location: "/repos/t", risk: "low" });
		writeFileSync(join(night, "scout.json"), JSON.stringify({ outdatedPackages: [pkg("pkg-1", "1.0.0", "1.1.0"), pkg("pkg-2", "2.0.0", "2.1.0")] }));

		const { createLeadTool } = await import("../dist/agents/lead.js");
		assert.deepEqual(await createLeadTool(night).execute({}, {} as never), { status: "ok", jobCount: 1 });
		assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(night, "state.json"), "utf8")).jobs), ["pkg-pkg-2"]);
		const left = JSON.parse(readFileSync(join(night, "remembered.json"), "utf8"));
		assert.deepEqual(left.map((j: { id: string; night: string; reason: string }) => [j.id, j.night, j.reason]), [["pkg-pkg-1", "night4", "tests fail"]]);
		assert.match(readFileSync(join(runs, "night-shift.log"), "utf8"), /Lead, left out 1 job[(]s[)] an earlier night gave up on, for example pkg-pkg-1 [(]night4: tests fail[)]/);
	} finally {
		delete process.env.NIGHTTRACE_RUNS_DIR;
		rmSync(runs, { recursive: true, force: true });
	}
});
