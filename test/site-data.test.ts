/**
 * The facts of a night for its page (src/site-data.ts), read from the run files:
 *   - a log line is cut into time, writer and text, and the job it is about is found
 *   - titles are short: a package shows its versions, a SonarQube job its kind and file, never the long rule text
 *   - a job gets its result, its path through the crew with times, its numbers with colours, and its own log lines
 *   - a merge the Auditor wants undone says so, and says who found it
 *   - the issues left to a person are grouped, the timeline counts by hour, and the totals add up
 *   - a night with no trace or no log gives an empty page, not an error
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { cardOf, columns, jobOf, parseLog, peopleOf, readCards, readNight, safeLink, shortReason, shortTitle, tidy } = await import("../dist/site-data.js");

const NL = String.fromCharCode(10);
const root = mkdtempSync(join(tmpdir(), "nighttrace-site-data-"));
const runs = join(root, "runs");
const RULE = "Promises must be awaited, end with a call to .catch";
const ATTACK = 'Fix <script>alert(1)</script> & "quotes"';
/** What a model's tool call can leave in a log line, written in two pieces. */
const LEFTOVER = ["<tool", "call>"].join("_");
const LONG = "merge - This change follows the recommendation of SonarQube, keeps the behaviour the same, passes every test run of the project and touches one file only, so it is safe and it also";

const LOG = [
	"2026-12-20T23:00:05+05:30, NightTrace, Night started: 2026-12-20T23:00:05+05:30 (stop 07:00)",
	`2026-12-20T23:01:00+05:30, Lead, Job sonar-A: Fix SonarQube BUG (MAJOR): ${RULE} (risk: 40)`,
	"2026-12-20T23:01:30+05:30, Lead, Planning the round",
	"2026-12-20T23:02:00+05:30, Jobs, sonar-A: step branch",
	"2026-12-20T23:03:00+05:30, Jobs, sonar-A: step fix",
	"2026-12-20T23:04:00+05:30, Fixer, sonar-A: round 1",
	"2026-12-20T23:05:00+05:30, Jobs, sonar-A: step test",
	"2026-12-20T23:06:00+05:30, Jobs, sonar-A: step guard",
	"2026-12-20T23:07:00+05:30, Jobs, sonar-A: step push",
	"2026-12-20T23:08:00+05:30, Jobs, sonar-A: step gate",
	`2026-12-20T23:20:00+05:30, Reviewer, PR #1 (nighttrace/sonar-A): ${LONG}`,
	"2026-12-20T23:30:00+05:30, Reviewer, PR #7 (nighttrace/old-job): merge - fine.",
	"2026-12-20T23:31:00+05:30, Reviewer, looked at 2 pull requests",
	`2026-12-20T23:40:00+05:30, Fixer, pkg-c8: gave up: gave-up: c8@12.0.0 needs Node 20+${LEFTOVER}`,
	"2026-12-21T00:50:00+05:30, NightTrace, round 2 started",
	"2026-12-21T09:00:00+05:30, Jobs, sonar-A: step fix",
	"this is not a line of the log",
].join(NL);

const state = (s: string) => ({ state: s, detail: s === "FAIL" ? "the issue is still open" : "" });
const AUDIT = { repo: "example/winston", pr: 1, jobId: "sonar-A", mergeSha: "abc", title: "t", verdict: "BAD", needsRevert: true, tries: 1, auditedAt: "2026-12-21T00:00:00+05:30", checks: { guards: state("PASS"), issueClosed: state("FAIL"), mainGate: state("PASS"), testsReach: state("PASS"), purpose: state("PASS") } };
const MAP = { name: "winston", description: "", language: "JavaScript", node: ">= 12", testCommand: "jest", testTool: "jest", dependencies: 2, devDependencies: 3, codeFiles: 6, testFiles: 3, mayChange: 7, folders: [{ name: "lib", code: 3, tests: 0, mayChange: 3 }], tests: [] };

/** A night of five jobs with its log, its watch log, an audit and a repo map. */
function night(name: string): string {
	const dir = join(runs, name);
	mkdirSync(join(dir, "jobs"), { recursive: true });
	const put = (file: string, value: unknown) => writeFileSync(join(dir, file), JSON.stringify(value));
	const job = (id: string, more: Record<string, unknown>) => put(join("jobs", `${id}.job.json`), { id, kind: "package-update", ...more });
	put("checkpoint.json", {});
	put("trace.json", [{ kind: "workflow.started", timestamp: "2026-12-20T17:30:00.000Z" }, { kind: "workflow.checkpointed", timestamp: "2026-12-20T19:30:00.000Z" }, { kind: "other" }]);
	put("state.json", { target: "/home/sam/winston" });
	const passed = [{ passed: true }, { passed: true }, { passed: true }];
	job("sonar-A", { kind: "issue-fix", title: `Fix SonarQube BUG (MAJOR): ${RULE}`, riskScore: 40, files: ["lib/winston/logger.js"], status: "merged", steps: ["branch", "fix", "test", "guard", "push", "gate"], rounds: [{}, {}], testResults: passed, prNumber: 1, prUrl: "https://github.com/example/winston/pull/1" });
	job("pkg-async", { title: "Update async from  to 3.2.6", riskScore: 70, status: "ready-for-review", prNumber: 2, prUrl: "https://github.com/example/winston/pull/2" });
	job("pkg-wait", { title: ATTACK, riskScore: 80, status: "ready-for-review", prNumber: 3, prUrl: "javascript:alert(1)", holdReason: "the fix also changes tests" });
	job("pkg-c8", { title: "Update c8 from 9.0.0 to 12.0.0", status: "gave-up", steps: ["branch", "fix"], rounds: [{}], testResults: [{ passed: false }], gaveUpReason: "gave-up: c8@12.0.0 needs Node 20+, but the project supports Node 12" });
	job("pkg-done", { title: "Update ms from 2.0.0 to 2.1.0", status: "already-fixed" });
	// An older card of the same job loses against its .job.json file, and Tirion's own files are not jobs
	put(join("jobs", "sonar-A.json"), { id: "sonar-A", status: "pending", title: "old" });
	put(join("jobs", "sonar-A.tirion.1.json"), { id: "x", status: "merged" });
	put(join("jobs", "no-status.json"), { id: "y" });
	writeFileSync(join(dir, "jobs", "broken.json"), "{");
	put("reviews.json", { 2: "merge", 7: "merge", 8: "keep" });
	const ask = " (review it in SonarQube)";
	put("needs-person.json", [{ key: "1", file: "test/a.test.js", message: `${RULE}${ask}` }, { key: "2", file: "test/b.test.js", message: `Add at least one assertion to this test case.${ask}` }, { key: "3", file: "test/b.test.js", message: `Add at least one assertion to this test case.${ask}` }]);
	put("merge-audit.json", [AUDIT]);
	put("repo-map.json", MAP);
	writeFileSync(join(runs, `${name}-watch.log`), ["2026-12-20T23:00:03+05:30 starting the night process (start 1)", "2026-12-20T23:10:00+05:30 the night process ended with code 137", "2026-12-20T23:10:30+05:30 starting the night process (start 2)"].join(NL));
	return dir;
}

test("site data: a log line is cut into time, writer and text, and its job is found", () => {
	const lines = parseLog(LOG);
	assert.equal(lines.length, 16);
	assert.deepEqual([lines[1].stamp, lines[1].who, lines[1].text], ["2026-12-20T23:01:00+05:30", "Lead", `Job sonar-A: Fix SonarQube BUG (MAJOR): ${RULE} (risk: 40)`]);
	assert.deepEqual(jobOf(lines[1]), { id: "sonar-A", text: `Job Fix SonarQube BUG (MAJOR): ${RULE} (risk: 40)` });
	assert.deepEqual(jobOf(lines[3]), { id: "sonar-A", text: "step branch" });
	assert.equal(jobOf(lines[10]).id, "sonar-A");
	for (const none of [lines[0].text === "" ? lines[0] : { who: "Lead", text: "Planning the round" }, { who: "Reviewer", text: "looked at 2 pull requests" }, { who: "Scout", text: "no colon here" }]) assert.equal(jobOf(none), undefined);
	assert.equal(tidy("Fixer", `gave up: gave-up: needs Node 20+${LEFTOVER}`), "gave up: needs Node 20+");
	assert.ok(tidy("Reviewer", LONG).endsWith("also…"));
	assert.equal(tidy("Reviewer", "merge - fine."), "merge - fine.");
	assert.equal(tidy("Fixer", LONG), LONG);
});

test("site data: titles and reasons are short, and the long SonarQube rule text is left out", () => {
	assert.equal(shortTitle("package-update", "Update winston from 3.2.1 to 3.3.0"), "winston 3.2.1 → 3.3.0");
	assert.equal(shortTitle("package-update", "Update accepts from 2.0.0 to 1.3.9"), "accepts 2.0.0 ↓ 1.3.9");
	assert.equal(shortTitle("package-update", "Update async from  to 3.2.6"), "async → 3.2.6");
	assert.equal(shortTitle("issue-fix", `Fix SonarQube BUG (MAJOR): ${RULE}`, ["lib/winston/logger.js"]), "SonarQube bug in logger.js");
	assert.equal(shortTitle("issue-fix", "Fix SonarQube CODE_SMELL (MINOR): Prefer Number.parseInt"), "SonarQube code smell");
	assert.equal(shortTitle("issue-fix", "Tidy the README"), "Tidy the README");
	const reasons = ["c8@12 needs Node 20+, but the project supports Node 12", "npm install failed", "the quality gate failed", "tests fail after 4 rounds", "the guard stopped it", "Tirion made no change", "no idea"];
	assert.deepEqual(reasons.map((reason) => shortReason(reason)), ["Node 20+", "npm failed", "Gate failed", "Tests failed", "Guard stop", "Tirion error", "Gave up"]);
	assert.equal(safeLink("https://github.com/example/winston/pull/1"), "https://github.com/example/winston/pull/1");
	for (const bad of ["javascript:alert(1)", "http://github.com/x", "https://github.com.evil.example/x", "https://github.com/a b", undefined]) assert.equal(safeLink(bad), undefined, String(bad));
});

test("site data: a job gets its result, its path with times, its numbers and its own log lines", async () => {
	night("night9");
	writeFileSync(join(runs, "night-shift.log"), LOG);
	const data = await readNight(runs, "night9", parseLog(LOG));
	assert.deepEqual([data.label, data.repo, data.project, data.day, data.span, data.sealed], ["Night 9", "example/winston", "winston", "20 Dec", "20 Dec 23:00 to 21 Dec 00:50", false]);
	const card = (key: string) => data.cards.find((c: { key: string }) => c.key === key);
	const fixed = card("sonar-A");
	assert.deepEqual([fixed.kind, fixed.title, fixed.time, fixed.stop, fixed.pr, fixed.url, fixed.slot, fixed.rounds], ["merged", "SonarQube bug in logger.js", "23:20", 7, 1, "https://github.com/example/winston/pull/1", 0, 2]);
	assert.deepEqual(fixed.at, { 1: "23:03", 2: "23:05", 3: "23:06", 4: "23:07", 5: "23:08", 6: "23:20" });
	assert.deepEqual(fixed.tiles, [[2, "Tirion rounds", "acc"], ["3/3", "test runs passed", "merged"], [18, "minutes", "acc"], [40, "risk / 100", "merged"], [1, "file", "acc"], ["Bad", "the Auditor's recheck", "quit"]]);
	assert.deepEqual(fixed.log[0], ["23:01", "Lead", "Picked the job (risk: 40)"]);
	assert.equal(fixed.log.length, 9);
	assert.equal(fixed.undo, "This merge should be undone: issueClosed: the issue is still open (found by the Auditor)");
	assert.deepEqual([card("pkg-async").kind, card("pkg-async").title, card("pkg-async").time, card("pkg-async").slot, card("pkg-async").undo], ["merged", "async → 3.2.6", "", -1, undefined]);
	assert.deepEqual([card("pkg-wait").kind, card("pkg-wait").url, card("pkg-wait").note, card("pkg-wait").stop, card("pkg-wait").tiles[1][2]], ["wait", undefined, "the fix also changes tests", 6, "quit"]);
	const gone = card("pkg-c8");
	assert.deepEqual([gone.kind, gone.title, gone.note, gone.stop, gone.slot], ["quit", "c8 9.0.0 → 12.0.0", "c8@12.0.0 needs Node 20+, but the project supports Node 12", 1, 0]);
	assert.deepEqual(gone.tiles, [["Node 20+", "reason", "quit"], [1, "Tirion round", "acc"], ["0/1", "test runs passed", "quit"], [2, "files", "acc"]].filter((tile) => tile[1] !== "files"));
	assert.deepEqual(gone.log, [["23:40", "Fixer", "gave up: c8@12.0.0 needs Node 20+"]]);
	assert.deepEqual([card("pkg-done").kind, card("pkg-done").stop], ["none", 1]);
	const older = card("pr-7");
	assert.deepEqual([older.kind, older.title, older.url, older.time, older.tiles.length], ["merged", "A pull request of an earlier night", "https://github.com/example/winston/pull/7", "23:30", 0]);
	assert.equal(card("pr-8"), undefined);
	// The long rule text is nowhere in what the page gets
	assert.equal(JSON.stringify(data).includes("end with a call"), false);
});

test("site data: people's issues are grouped, the timeline counts by hour, and the totals add up", async () => {
	const data = await readNight(runs, "night9", parseLog(LOG));
	assert.deepEqual(data.people.map((group: { title: string; count: number; files: string[] }) => [group.title, group.count, group.files]), [["Add at least one assertion to this test case.", 2, ["test/b.test.js"]], ["Promises must be awaited", 1, ["test/a.test.js"]]]);
	assert.deepEqual(data.people[0].tiles, [[2, "places", "wait"], [1, "file", "acc"]]);
	assert.deepEqual(peopleOf(undefined), []);
	assert.deepEqual(data.hours, ["23:00", "00:00"]);
	assert.deepEqual(data.rows.map((row: { cells: number[] }) => row.cells), [[2, 0], [0, 0], [1, 0], [1, 0]]);
	const t = data.totals;
	assert.deepEqual([t.jobs, t.merged, t.person, t.quit, t.runTime, t.kills, t.recovery], [5, 3, 4, 1, "1.8 h", 1, "30 s"]);
	assert.ok(t.checked >= t.passed && data.proof.length > 0 && data.proof.every((check: string[]) => check[1].charAt(0) === check[1].charAt(0).toUpperCase()));
	assert.equal(data.map[0], "winston is written in JavaScript and supports Node >= 12. Its tests run with jest.");
	assert.ok(data.map.includes("lib: 3 code, 0 tests, may change 3"));
	assert.equal(columns(Date.parse("2026-12-20T20:05:10Z"), Date.parse("2026-12-20T20:08:00Z")).labels.join(" "), "20:05 20:06 20:07");
	assert.equal(columns(Date.parse("2026-12-20T20:00:00Z"), Date.parse("2026-12-20T20:30:00Z")).labels.length, 6);
	assert.equal(columns(Date.parse("2026-12-20T20:00:00Z"), Date.parse("2026-12-20T21:00:00Z")).labels.join(" "), "20:00 20:15 20:30 20:45");
});

test("site data: a merge a person marked says so, and a night with no trace gives an empty page", async () => {
	const lines = parseLog(LOG).filter((line: { text: string }) => line.text.startsWith("sonar-A: ")).map((line: { text: string }) => ({ ...line, text: line.text.slice(9) }));
	const marked = cardOf({ id: "sonar-A", status: "merged" }, lines.slice(0, 2), undefined, { ...AUDIT, verdict: "SOUND", needsRevert: false, markedBy: "person" });
	assert.ok(marked.undo.endsWith("(found by a person)"));
	assert.deepEqual(marked.tiles.at(-1), ["Sound", "the Auditor's recheck", "merged"]);
	assert.equal(cardOf({ id: "z", status: "merged" }, [], undefined, { ...AUDIT, verdict: "SOUND", needsRevert: false }).undo, undefined);
	assert.equal(cardOf({ id: "z", status: "ready-for-review" }, [], "close").kind, "quit");
	assert.equal(cardOf({ id: "z", status: "waits-for-gate", riskScore: 60 }, []).tiles[1][2], "wait");

	const dir = join(runs, "plain");
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "checkpoint.json"), "{}");
	const empty = await readNight(runs, "plain", parseLog(LOG));
	assert.deepEqual([empty.label, empty.repo, empty.day, empty.span, empty.cards.length, empty.people.length, empty.hours.length, empty.map.length], ["plain", "", "", "", 0, 0, 0, 0]);
	assert.deepEqual([empty.totals.runTime, empty.totals.recovery, empty.totals.kills], ["-", "-", 0]);
	// Two nights that ran at the same time: a later line of the other night comes first in the file, and the start stays right
	const mixed = parseLog(["2026-12-20T23:16:00+05:30, NightTrace, a line of the other night", LOG].join(NL));
	night("night8");
	assert.equal((await readNight(runs, "night8", mixed)).span, (await readNight(runs, "night8", parseLog(LOG))).span);
	assert.deepEqual(readCards(join(root, "no-such-night")), []);
	rmSync(root, { recursive: true, force: true });
});
