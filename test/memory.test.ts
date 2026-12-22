/**
 * NightTrace's memory across nights in Omega's memory store (src/memory.ts).
 *   - the give-ups on the job cards are written to the store once, and a second question adds nothing
 *   - the memory outlasts the night folder a give-up came from, and it is kept per repository
 *   - a memory file that cannot be read does not stop the night: the job cards answer
 *   - the Lead asks the memory and says in the night log what was written
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { MEMORY_FILE, memoryFile, memoryRepo, recallGiveUps } = await import("../dist/memory.js");

/** A runs folder with one night: its target and its job cards. */
function addNight(runs: string, night: string, target: string, cards: object[]): string {
	const dir = join(runs, night);
	mkdirSync(join(dir, "jobs"), { recursive: true });
	writeFileSync(join(dir, "state.json"), JSON.stringify({ target }));
	cards.forEach((card, i) => writeFileSync(join(dir, "jobs", `job-${i}.job.json`), JSON.stringify(card)));
	return dir;
}

const c8 = { id: "pkg-c8", title: "Update c8 from 10.1.3 to 12.0.0", status: "gave-up", gaveUpReason: "gave-up: c8@12.0.0 needs Node 20+, but the project supports Node 18" };
const seven = { id: "sonar-7", title: "Fix seven", status: "gave-up", gaveUpReason: "tests fail" };

test("memory: the give-ups on the job cards are written to Omega's memory once, and the file can be read by a person", async () => {
	const runs = mkdtempSync(join(tmpdir(), "nighttrace-memory-"));
	try {
		addNight(runs, "night4", "/repos/t", [c8, seven, { id: "pkg-ok", title: "Update ok", status: "merged" }]);
		const night = addNight(runs, "night5", "/repos/t", []);
		assert.equal(memoryFile(night), join(runs, MEMORY_FILE));
		assert.equal(memoryRepo("/repos/t"), "t");

		const first = await recallGiveUps(night, "/repos/t");
		assert.deepEqual([first.added, first.held], [2, 2]);
		assert.deepEqual(first.giveUps.get("pkg-c8"), { night: "night4", title: c8.title, reason: c8.gaveUpReason });
		assert.deepEqual([...first.giveUps.keys()].sort((a, b) => a.localeCompare(b)), ["pkg-c8", "sonar-7"]);

		const again = await recallGiveUps(night, "/repos/t");
		assert.deepEqual([again.added, again.held], [0, 2]);
		const text = readFileSync(join(runs, MEMORY_FILE), "utf8");
		assert.equal(text.includes("night4 gave up on pkg-c8"), true);
		assert.equal(existsSync(join(runs, MEMORY_FILE + ".key")), false);
	} finally {
		rmSync(runs, { recursive: true, force: true });
	}
});

test("memory: it outlasts the night folder a give-up came from, a later night wins, and each repository has its own", async () => {
	const runs = mkdtempSync(join(tmpdir(), "nighttrace-memory-"));
	try {
		const night4 = addNight(runs, "night4", "/repos/t", [c8]);
		const night = addNight(runs, "night6", "/repos/t", []);
		await recallGiveUps(night, "/repos/t");
		rmSync(night4, { recursive: true, force: true });
		addNight(runs, "night5", "/repos/t", [{ ...c8, gaveUpReason: "tests fail" }]);

		const recall = await recallGiveUps(night, "/repos/t");
		assert.deepEqual([recall.added, recall.held], [1, 2]);
		assert.deepEqual(recall.giveUps.get("pkg-c8"), { night: "night5", title: c8.title, reason: "tests fail" });

		const other = await recallGiveUps(addNight(runs, "night7", "/repos/other", []), "/repos/other");
		assert.deepEqual([other.added, other.held, other.giveUps.size], [0, 0, 0]);
		assert.deepEqual(await recallGiveUps(night, undefined), { giveUps: new Map(), held: 0, added: 0 });
	} finally {
		rmSync(runs, { recursive: true, force: true });
	}
});

test("memory: a memory file that cannot be read does not stop the night, the job cards answer", async () => {
	const runs = mkdtempSync(join(tmpdir(), "nighttrace-memory-"));
	try {
		addNight(runs, "night4", "/repos/t", [seven]);
		const night = addNight(runs, "night5", "/repos/t", []);
		writeFileSync(join(runs, MEMORY_FILE), "this is not a memory file");
		const recall = await recallGiveUps(night, "/repos/t");
		assert.deepEqual([recall.added, recall.held], [0, 0]);
		assert.deepEqual(recall.giveUps.get("sonar-7"), { night: "night4", title: "Fix seven", reason: "tests fail" });
	} finally {
		rmSync(runs, { recursive: true, force: true });
	}
});

test("memory: the Lead asks Omega's memory and says in the night log what was written", async () => {
	const runs = mkdtempSync(join(tmpdir(), "nighttrace-memory-"));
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
		const log = readFileSync(join(runs, "night-shift.log"), "utf8");
		assert.equal(log.includes("Lead, Omega memory: 1 new give-up(s) written, 1 held for this repository"), true);
		assert.equal(log.includes("Lead, left out 1 job(s) an earlier night gave up on, for example pkg-pkg-1 (night4: tests fail)"), true);
		assert.equal(readFileSync(join(runs, MEMORY_FILE), "utf8").includes("night4 gave up on pkg-pkg-1"), true);
	} finally {
		delete process.env.NIGHTTRACE_RUNS_DIR;
		rmSync(runs, { recursive: true, force: true });
	}
});
