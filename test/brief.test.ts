/**
 * Morning Brief tests: the facts from seeded job state, the email card, the Discord and Slack messages,
 * and delivery with a fake fetch and a fake email sender (no network).
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdirSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const runs = join(tmpdir(), `nighttrace-brief-${Date.now()}-${Math.random().toString(36).slice(2)}`);
mkdirSync(runs, { recursive: true });
process.env.NIGHTTRACE_RUNS_DIR = runs;
process.env.TARGET_REPO = "owner/repo";
process.env.SONAR_PROJECT_KEY = "owner_repo";

const { buildBrief, formatDuration, actions } = await import("../dist/brief.js");
const { briefEmailHtml } = await import("../dist/brief-email.js");
const { discordPayload, slackPayload } = await import("../dist/brief-chat.js");
const { deliverBrief, webhookProblem, readEnvFile } = await import("../dist/deliver.js");
const { mimeMessage, oneLine } = await import("../dist/smtp.js");

const START = Date.parse("2026-12-20T23:00:00+05:30");
const LOG = [
	"2026-12-20T22:00:00+05:30, Scout, Found 99 open SonarQube issue(s)",
	"2026-12-20T23:00:05+05:30, Scout, Found 32 open SonarQube issue(s)",
	"2026-12-21T06:30:00+05:30, Scout, Found 26 open SonarQube issue(s)",
];

function seedNight(name: string): string {
	const night = join(runs, name);
	mkdirSync(join(night, "jobs"), { recursive: true });
	const pass = [{ run: 1, passed: true }, { run: 2, passed: true }, { run: 3, passed: true }];
	const evidence = { sha: "c05fac91262750964948c95eb4db777b42c200b6", tests: { runs: 3, passed: 3 }, guard: "PASS", sonar: "PASS", checkedAt: "2026-12-21T01:00:00.000Z" };
	const jobs = [
		{ id: "a", title: "Fix SonarQube CODE_SMELL (MINOR): Prefer `Number.parseInt`.", status: "merged", prNumber: 1, testResultsData: pass, evidence },
		{ id: "b", title: "Fix SonarQube CODE_SMELL (BLOCKER): Add an assertion.", status: "ready-for-review", riskScore: 50, prNumber: 2, testResultsData: pass, evidence },
		{ id: "c", title: "Update pkg", status: "ready-for-review", riskScore: 10, prNumber: 3, testResultsData: pass, evidence },
		{ id: "d", title: "Fix tests", status: "gave-up", testResultsData: [{ run: 1, passed: false }] },
	];
	for (const j of jobs) writeFileSync(join(night, "jobs", `${j.id}.job.json`), JSON.stringify(j));
	writeFileSync(join(night, "jobs", "a.json"), JSON.stringify({ id: "a", title: "old", status: "fixing" }));
	writeFileSync(join(night, "starts.json"), JSON.stringify([{ at: "2026-12-20T23:00:00+05:30", ms: START, pid: 1 }, { at: "2026-12-21T02:00:00+05:30", ms: START + 3 * 3600000, pid: 2 }]));
	writeFileSync(join(night, "needs-person.json"), JSON.stringify([{ key: "k1" }, { key: "k2" }]));
	return night;
}

test("brief: facts come from job state, starts and the log of this night", () => {
	const b = buildBrief(seedNight("n1"), LOG, [3], "https://github.com/owner/repo/issues/9", START + 8 * 3600000 + 12 * 60000);
	assert.equal(b.night, "n1");
	assert.equal(b.date, "December 20");
	assert.equal(b.duration, "8h 12m");
	assert.equal(b.starts, 2);
	assert.equal(b.jobs, 4);
	assert.equal(b.verified, 3, "jobs whose evidence shows the tests, the guard and the gate passed");
	assert.equal(b.merged, 2, "PR #3 was merged by the Reviewer");
	assert.equal(b.prs, 3);
	assert.equal(`${b.testsPassed}/${b.testsRun}`, "9/10");
	assert.equal(b.issuesStart, 32, "the line from before the first start is not this night's");
	assert.equal(b.issuesEnd, 26);
	assert.equal(b.gaveUp, 1);
	assert.equal(b.needsPerson, 2);
	assert.deepEqual(b.waiting, [{ pr: 2, risk: 50, title: "Add an assertion.", reason: "person" }]);
	assert.equal(b.links.sonar, "https://sonarcloud.io/summary/overall?id=owner_repo");
	assert.equal(formatDuration(65 * 60000), "1h 05m");
	assert.equal(actions(b).main, "PR #2 waits for your review: risk 50 is over the auto-merge limit of 40.");
	assert.equal(actions(b).more, "1 job(s) gave up · 2 SonarQube issue(s) need a person");
});

test("brief: email card, Discord embed and Slack message carry the same facts", () => {
	const b = buildBrief(seedNight("n2"), LOG, [3], "https://github.com/owner/repo/issues/9", START + 3600000);
	const html = briefEmailHtml(b);
	assert.ok(html.includes("FIXES MERGED"));
	assert.ok(html.includes("Sonar 32 → 26"));
	assert.ok(html.includes("Needs you: 1 pull request to approve"));
	assert.ok(html.includes('href="https://github.com/owner/repo/pull/2"'));
	assert.ok(html.includes("Prefer") === false, "a merged job is not an action");
	const d = discordPayload(b) as { embeds: { color: number; fields: { name: string; value: string }[] }[]; allowed_mentions: { parse: string[] } };
	assert.equal(d.embeds[0].color, 0xa855f7);
	assert.deepEqual(d.allowed_mentions.parse, []);
	assert.ok(d.embeds[0].fields.some((f) => f.name === "Action required" && f.value.includes("(https://github.com/owner/repo/pull/2)")));
	const s = slackPayload(b) as { text: string; blocks: { type: string }[] };
	assert.equal(s.text, "NightTrace: 2 fixes merged on repo, 1 PR needs you");
	assert.ok(JSON.stringify(s.blocks).includes("<https://github.com/owner/repo/pull/2|PR #2>"));
});

test("brief: nothing waiting says so, and the report link falls back to the runs folder", () => {
	const night = join(runs, "n3");
	mkdirSync(join(night, "jobs"), { recursive: true });
	writeFileSync(join(night, "jobs", "a.job.json"), JSON.stringify({ id: "a", title: "x", status: "merged", prNumber: 1 }));
	const html = briefEmailHtml(buildBrief(night, [], [], undefined, START));
	assert.ok(html.includes("Needs you: nothing this morning"));
	assert.ok(html.includes("https://github.com/vitatAkhil/nighttrace/blob/main/runs/n3/morning-report.md"), "no issue link: the report in the runs folder");
});

test("deliver: off by default, writes only morning-brief.html", async () => {
	delete process.env.NIGHT_DELIVER;
	const night = seedNight("n4");
	let calls = 0;
	const r = await deliverBrief(night, LOG, [], undefined, { fetchFn: (async () => { calls++; return new Response("ok"); }) as unknown as typeof fetch, envFile: join(runs, "none.env") });
	assert.deepEqual(r, []);
	assert.equal(calls, 0);
	assert.ok(existsSync(join(night, "morning-brief.html")));
});

test("deliver: sends to Slack, Discord and email once per night, settings from the .env file", async () => {
	process.env.NIGHT_DELIVER = "on";
	const night = seedNight("n5");
	const env = join(runs, "test.env");
	writeFileSync(env, ["SLACK_WEBHOOK_URL=https://hooks.slack.com/services/T/B/x", 'DISCORD_WEBHOOK_URL="https://discord.com/api/webhooks/1/abc"', "GMAIL_USER=me@example.com", "GMAIL_APP_PASSWORD=abcd efgh ijkl mnop", "MAIL_TO=me@example.com", "MAIL_NAME=Akhil", "# a comment"].join("\n"));
	const posts: { url: string; body: string }[] = [];
	const fetchFn = (async (url: string, init: RequestInit) => { posts.push({ url, body: String(init.body) }); return new Response("ok"); }) as unknown as typeof fetch;
	const mails: { appPassword: string; subject: string; html: string; text?: string }[] = [];
	const sendMail = async (m: { user: string; appPassword: string; to: string; subject: string; html: string; text?: string }) => { mails.push(m); };
	const first = await deliverBrief(night, LOG, [], undefined, { fetchFn, envFile: env, sendMail });
	assert.deepEqual(first.map((x) => `${x.channel}:${x.sent}`), ["Slack:true", "Discord:true", "email:true"]);
	assert.equal(posts[0].url, "https://hooks.slack.com/services/T/B/x");
	assert.ok(JSON.parse(posts[1].body).embeds[0].title.includes("Morning Brief"));
	assert.equal(mails[0].appPassword, "abcdefghijklmnop");
	assert.ok(mails[0].html.includes("Hi Akhil, Good Morning"));
	assert.ok(mails[0].text?.includes("Hi Akhil, Good Morning"));
	assert.equal(mails[0].subject, "NightTrace: 1 fix merged on repo, 2 PRs need you");
	const again = await deliverBrief(night, LOG, [], undefined, { fetchFn, envFile: env, sendMail });
	assert.ok(again.every((x) => !x.sent && x.reason === "already sent this night"));
	assert.equal(posts.length, 2);
	assert.ok(JSON.parse(readFileSync(join(night, "delivered.json"), "utf8")).Slack);
	delete process.env.NIGHT_DELIVER;
});

test("deliver: a wrong webhook or a failed send is reported, never thrown", async () => {
	process.env.NIGHT_DELIVER = "on";
	const night = seedNight("n6");
	const env = join(runs, "bad.env");
	writeFileSync(env, "SLACK_WEBHOOK_URL=https://example.com/hook\nDISCORD_WEBHOOK_URL=https://discord.com/api/webhooks/1/abc\n");
	const fetchFn = (async () => new Response("no", { status: 404 })) as unknown as typeof fetch;
	const r = await deliverBrief(night, LOG, [], undefined, { fetchFn, envFile: env });
	assert.equal(r[0].reason, "SLACK_WEBHOOK_URL does not start with https://hooks.slack.com/");
	assert.equal(r[1].reason, "the webhook answered HTTP 404");
	assert.equal(r[2].reason, "GMAIL_USER, GMAIL_APP_PASSWORD and MAIL_TO are not all set");
	assert.ok(!existsSync(join(night, "delivered.json")));
	assert.equal(webhookProblem("X", "", ["https://a/"]), "X is not set");
	assert.equal(readEnvFile(join(runs, "missing.env")).size, 0);
	delete process.env.NIGHT_DELIVER;
});

test("smtp: one-line headers and a base64 body with short lines", () => {
	assert.equal(oneLine("a\r\nBcc: x"), "a  Bcc: x");
	const m = mimeMessage({ user: "me@example.com", appPassword: "p", to: "you@example.com\nBcc: evil@example.com", subject: "Brief", html: "<p>" + "x".repeat(300) + "</p>" });
	const lines = m.split("\r\n");
	assert.ok(lines.includes("To: you@example.com Bcc: evil@example.com"), "no new header line");
	assert.ok(!lines.some((l) => l.startsWith("Bcc:")));
	assert.ok(lines.slice(lines.indexOf("") + 1).every((l) => l.length <= 76 && !l.startsWith(".")));
});