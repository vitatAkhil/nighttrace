/**
 * Morning Brief email tests: restarts from the watch log, grouped skip reasons, the short lines,
 * subject and preview text, the HTML email, the Slack message and the two-part (text and HTML) message,
 * and the Omega line: Omega's own record of the night.
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const runs = join(tmpdir(), `nighttrace-email-${Date.now()}-${Math.random().toString(36).slice(2)}`);
mkdirSync(runs, { recursive: true });
process.env.NIGHTTRACE_RUNS_DIR = runs;
process.env.TARGET_REPO = "owner/repo";
process.env.SONAR_PROJECT_KEY = "owner_repo";

const { buildBrief } = await import("../dist/brief.js");
const { restarts, testRunsInLog, clockText, stepText, skipSummary, shortDay, nightLabel, omegaFacts } = await import("../dist/brief-facts.js");
const { briefLines, briefSubject, preheader, briefText } = await import("../dist/brief-lines.js");
const { briefEmailHtml } = await import("../dist/brief-email.js");
const { slackPayload } = await import("../dist/brief-chat.js");
const { mimeMessage } = await import("../dist/smtp.js");

const at = (t: string) => ({ at: t, ms: Date.parse(t), pid: 1 });
const STARTS = [at("2026-12-20T23:00:04+05:30"), at("2026-12-20T23:38:54+05:30"), at("2026-12-20T23:56:48+05:30")];
const LOG = [
	"2026-12-20T23:00:05+05:30, Scout, Found 140 open SonarQube issue(s)",
	"2026-12-20T23:37:52+05:30, Jobs, sonar-c: step fix",
	"2026-12-20T23:38:54+05:30, Jobs, sonar-c: resume at fix",
	"2026-12-20T23:55:07+05:30, Jobs, pkg-a: step fix",
	"2026-12-21T05:53:57+05:30, Scout, Found 133 open SonarQube issue(s)",
];

function seedNight(name: string): string {
	const night = join(runs, name);
	mkdirSync(join(night, "jobs"), { recursive: true });
	const pass = [{ passed: true }, { passed: true }, { passed: true }];
	const evidence = { sha: "c05fac91262750964948c95eb4db777b42c200b6", tests: { runs: 3, passed: 3 }, guard: "PASS", sonar: "PASS", checkedAt: "2026-12-21T01:00:00.000Z" };
	const jobs = [
		{ id: "pkg-a", title: "Update a", status: "merged", prNumber: 1, testResults: pass, evidence },
		{ id: "sonar-b", title: "Fix SonarQube BUG (MAJOR): b", status: "ready-for-review", riskScore: 10, prNumber: 2, testResults: pass, evidence },
		{ id: "sonar-c", title: "Fix SonarQube BUG (MAJOR): c", status: "ready-for-review", riskScore: 55, prNumber: 3, testResults: pass, evidence },
		{ id: "pkg-d", title: "Update d", status: "gave-up", gaveUpReason: "gave-up: jest@30.5.2 needs Node 18+, but the project supports Node 12", testResults: [{ passed: false }] },
		{ id: "pkg-e", title: "Update e", status: "gave-up", gaveUpReason: "gave-up: eslint@10.17.0 needs Node 20+, but the project supports Node 12" },
		{ id: "pkg-f", title: "Update f", status: "gave-up", gaveUpReason: "gave-up: npm install failed" },
		{ id: "pkg-g", title: "Update g", status: "gave-up", gaveUpReason: "guard: out-of-scope files: jest.config.js" },
	];
	for (const j of jobs) writeFileSync(join(night, "jobs", `${j.id}.job.json`), JSON.stringify(j));
	writeFileSync(join(night, "starts.json"), JSON.stringify(STARTS));
	writeFileSync(join(night, "needs-person.json"), JSON.stringify([{ key: "k1" }, { key: "k2" }]));
	writeFileSync(`${night}-watch.log`, [
		"2026-12-20T23:00:03+05:30 starting the night process (start 1)",
		"2026-12-20T23:38:23+05:30 the night process ended with code 137",
		"2026-12-20T23:56:17+05:30 the night process ended with code 137",
		"2026-12-21T07:00:09+05:30 the night process ended with code 0",
	].join("\n"));
	return night;
}

const MORNING = Date.parse("2026-12-21T07:00:00+05:30");

test("facts: restarts use the watch log, then the night log; small helpers", () => {
	const r = restarts(seedNight("night3"), STARTS, LOG);
	assert.deepEqual(r, [
		{ stoppedAt: "2026-12-20T23:38:23+05:30", seconds: 31, step: "fix" },
		{ stoppedAt: "2026-12-20T23:56:17+05:30", seconds: 31 },
	]);
	const noWatch = restarts(join(runs, "no-such-night"), STARTS.slice(0, 2), LOG);
	assert.deepEqual(noWatch, [{ stoppedAt: "2026-12-20T23:37:52+05:30", seconds: 62, step: "fix" }]);
	assert.deepEqual(testRunsInLog(["t, Fixer, x: test run 1/3 failed", "t, Fixer, x: test run 1/3 passed", "t, Fixer, x: round 2"]), { passed: 1, run: 2 });
	const logged = buildBrief(seedNight("night6"), [...LOG, "2026-12-21T00:08:49+05:30, Fixer, pkg-d: test run 1/3 failed"], [2], undefined, MORNING);
	assert.equal(`${logged.testsPassed}/${logged.testsRun}`, "0/1", "with test run lines in the log, the log counts");
	assert.equal(clockText("2026-12-20T23:38:23+05:30"), "11:38 PM");
	assert.equal(clockText("2026-12-21T00:05:00+05:30"), "12:05 AM");
	assert.equal(stepText("fix"), "step 2 of 6 (fix)");
	assert.equal(stepText("odd"), "step odd");
	assert.equal(skipSummary(["x needs Node 18+", "y needs Node 20+", "npm install failed", "guard: out-of-scope files: a", "?"]), "2 need a newer Node, 1 failed to install, 1 out of scope, 1 for another reason");
	assert.equal(skipSummary(["x needs Node 18+"]), "1 needs a newer Node");
	assert.equal(shortDay("2026-12-21T07:00:00+05:30"), "DEC 21");
	assert.equal(nightLabel("night3"), "NIGHT 03");
	assert.equal(nightLabel("demo"), "DEMO");
});

test("lines: the same short lines for the email, the text part and Slack", () => {
	const b = { ...buildBrief(seedNight("night4"), LOG, [2], undefined, MORNING), name: "Akhil" };
	assert.equal(briefSubject(b), "NightTrace: 2 fixes merged on repo, 1 PR needs you");
	assert.equal(preheader(b), "2 merged · Sonar 140 → 133 · gate passed · restarted 2× safely");
	const text = briefText(b);
	for (const line of [
		"DEC 21 · NIGHT 04 · owner/repo · 8h 00m",
		"Hi Akhil, Good Morning",
		"- 2 pull requests merged (1 package update, 1 SonarQube fix)",
		"- SonarQube issues: 140 → 133",
		"- 9 of 10 test runs passed",
		"- 4 jobs skipped safely (2 need a newer Node, 1 failed to install, 1 out of scope)",
		"- 2 SonarQube issues left for a person to decide",
		"- 11:38 PM: the process stopped. Picked up again 31 seconds later at step 2 of 6 (fix)",
		"- 11:56 PM: the process stopped. Picked up again 31 seconds later, with finished jobs skipped",
		"- SonarQube quality gate: Passed on all 3 PRs",
		"- Needs you: 1 pull request to approve (PR #3: https://github.com/owner/repo/pull/3)",
		"- Ran 8h 00m in total (2 stops; longest stretch without a stop: 7h 03m)",
		"View Full Report: https://github.com/vitatAkhil/nighttrace/blob/main/runs/night4/morning-report.md",
		"GitHub PRs: https://github.com/owner/repo/pulls?q=is%3Apr",
	]) assert.ok(text.includes(line), `text has: ${line}`);
	assert.deepEqual(briefLines(b).map((l) => l.tone).slice(0, 2), ["plain", "warn"], "merged work first, then what needs a person");
	const places = ["pull requests merged", "Needs you", "skipped safely", "left for a person", "the process stopped", "SonarQube quality gate", "SonarQube issues", "test runs passed", "Ran 8h 00m"].map((part) => text.indexOf(`- ${part}`) >= 0 ? text.indexOf(`- ${part}`) : text.indexOf(part));
	assert.deepEqual(places, [...places].sort((x, y) => x - y), "the most important lines come first");
});

test("email: banner, greeting, lines and buttons; Slack: the same lines", () => {
	const b = { ...buildBrief(seedNight("night5"), LOG, [2], "https://github.com/owner/repo/issues/9", MORNING), name: "Akhil" };
	const html = briefEmailHtml(b);
	for (const part of ["MORNING</span>", "FIXES MERGED", ">2 fixes merged</div>", ">1 pull request waits. 4 jobs were given up.</div>", "Sonar 140 → 133", "Tests 9/10", "NIGHT 05", "DEC 21", "8H 00M", "Hi Akhil, Good Morning",
		"<b style=\"color:#f2f2f4;\">step 2 of 6 (fix)</b>", "Passed on all 3 PRs", 'href="https://github.com/owner/repo/pull/3"', 'href="https://github.com/owner/repo/issues/9"',
		"https://raw.githubusercontent.com/vitatAkhil/nighttrace/main/docs/email/cal.png", "2 merged · Sonar 140 → 133"]) {
		assert.ok(html.includes(part), `html has: ${part}`);
	}
	assert.ok(!html.includes("<svg"), "no SVG: Gmail does not show it");
	const s = slackPayload(b) as { text: string; blocks: { text?: { text: string } }[] };
	assert.equal(s.text, briefSubject(b));
	const all = JSON.stringify(s.blocks);
	assert.ok(all.includes("*Hi Akhil, Good Morning*"));
	assert.ok(all.includes("• SonarQube issues: *140 → 133*"));
	assert.ok(all.includes(":large_orange_square: Needs you: 1 pull request to approve · <https://github.com/owner/repo/pull/3|PR #3>"));
	const plain = { ...b, name: "", merged: 0, mergedPackages: 0, mergedSonar: 0 };
	assert.ok(briefEmailHtml(plain).includes(">Good Morning<") && briefEmailHtml(plain).includes(">No fix was merged</div>"));
});

test("email: the lines are numbered 01, 02, ... with a small pill and a dotted line under each", () => {
	const b = { ...buildBrief(seedNight("night6"), LOG, [2], undefined, MORNING), name: "Akhil" };
	const html = briefEmailHtml(b);
	const count = briefLines(b).length;
	assert.equal(count, 10);
	for (let i = 1; i <= count; i++) {
		assert.ok(html.includes(`>${String(i).padStart(2, "0")}</span></td>`), `line ${i} is numbered`);
	}
	assert.ok(!html.includes("&#9632;"), "no squares any more");
	assert.ok(html.includes('background:#d9d4ff;border-radius:8px;padding:0 5px;">01</span>'), "plain lines start with the violet pill");
	assert.ok(html.includes('background:#c9e5ff;border-radius:8px;padding:0 5px;">03</span>'), "the next plain line takes the blue pill");
	assert.ok(html.includes('background:#c2f0d2;border-radius:8px;padding:0 5px;">07</span>'), "the gate line has the green pill");
	assert.ok(html.includes('background:#ffe1b8;border-radius:8px;padding:0 5px;">02</span>'), "Needs you has the amber pill");
	assert.equal(html.split("border-bottom:1px dotted #66676e;").length - 1, count * 2, "a dotted line under each line");
});

test("smtp: with a text part the message is multipart/alternative, text first", () => {
	const fakeKey = "p";
	const m = mimeMessage({ user: "me@example.com", appPassword: fakeKey, to: "you@example.com", subject: "Brief", html: "<p>hi</p>".repeat(40), text: "hi ".repeat(60) });
	const lines = m.split("\r\n");
	const boundary = /boundary="([^"]+)"/.exec(m)?.[1] ?? "";
	assert.ok(boundary.length > 0);
	assert.ok(lines.indexOf("Content-Type: text/plain; charset=utf-8") < lines.indexOf("Content-Type: text/html; charset=utf-8"));
	assert.equal(lines.filter((l) => l === `--${boundary}`).length, 2);
	assert.equal(lines.at(-1), `--${boundary}--`);
	const textStart = lines.indexOf("Content-Type: text/plain; charset=utf-8") + 3;
	const textEnd = lines.indexOf(`--${boundary}`, textStart);
	assert.equal(Buffer.from(lines.slice(textStart, textEnd).join(""), "base64").toString("utf8"), "hi ".repeat(60));
	assert.ok(lines.every((l) => l.length <= 76 && !l.startsWith(".")));
	assert.ok(!mimeMessage({ user: "a@b.c", appPassword: fakeKey, to: "d@e.f", subject: "s", html: "<p>x</p>" }).includes("multipart"));
});

test("Omega line: Omega's own record of the night, counted from its trace and its journal", () => {
	const night = seedNight("night7");
	const kinds = ["workflow.started", "workflow.step.started", "workflow.step.started", "tool.started", "workflow.checkpointed", "workflow.checkpointed", "workflow.checkpointed", "workflow.finished"];
	writeFileSync(join(night, "trace.json"), JSON.stringify(kinds.map((kind, i) => ({ id: `evt_${i}`, kind }))));
	writeFileSync(join(night, "journal.jsonl"), `{"entry":1}
{"entry":2}
`);
	assert.deepEqual(omegaFacts(night), { workflows: 1, steps: 2, tools: 1, checkpoints: 3, journal: 2 });
	const b = buildBrief(night, LOG, [2], undefined, MORNING);
	assert.ok(briefText(b).includes("- Omega ran the night: 1 workflow, 2 steps, 3 checkpoints saved (1 tool run, 2 journal entries)"));
	assert.equal(briefLines(b).length, 11, "one line more than a night without a trace");
	assert.ok(briefEmailHtml(b).includes("1 workflow, 2 steps"));
	assert.ok(JSON.stringify(slackPayload(b)).includes("Omega ran the night"));
	assert.equal(omegaFacts(join(runs, "no-such-night")), undefined);
	writeFileSync(join(night, "trace.json"), "{ not json");
	assert.equal(omegaFacts(night), undefined, "a half-written trace gives no line");
	assert.equal(briefLines(buildBrief(night, LOG, [2], undefined, MORNING)).length, 10);
});

test("Omega line: night 3's real trace and journal", () => {
	const night3 = join(import.meta.dirname, "..", "runs", "night3");
	assert.deepEqual(omegaFacts(night3), { workflows: 19, steps: 101, tools: 67, checkpoints: 116, journal: 132 });
});
