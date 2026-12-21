/**
 * Morning Brief email to several people: MAIL_TO with commas, one email for each person,
 * greeted by the name at the same place in MAIL_NAME (fake email sender, no network).
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const runs = join(tmpdir(), `nighttrace-mail-${Date.now()}-${Math.random().toString(36).slice(2)}`);
mkdirSync(runs, { recursive: true });
process.env.NIGHTTRACE_RUNS_DIR = runs;
process.env.TARGET_REPO = "owner/repo";
process.env.SONAR_PROJECT_KEY = "owner_repo";

const { deliverBrief, mailRecipients } = await import("../dist/deliver.js");

test("mailRecipients pairs each address with the name at the same place", () => {
	assert.deepEqual(mailRecipients("a@example.com, b@example.com", "Akhil, Sam"), [{ to: "a@example.com", name: "Akhil" }, { to: "b@example.com", name: "Sam" }]);
	assert.deepEqual(mailRecipients("a@example.com,b@example.com,", "Akhil"), [{ to: "a@example.com", name: "Akhil" }, { to: "b@example.com", name: "" }]);
	assert.deepEqual(mailRecipients("", "Akhil"), []);
});

test("deliver: one email for each person, greeted by their own name; the saved copy greets the first person only", async () => {
	process.env.NIGHT_DELIVER = "on";
	const night = join(runs, "n7");
	mkdirSync(join(night, "jobs"), { recursive: true });
	writeFileSync(join(night, "starts.json"), JSON.stringify([{ at: "2026-12-20T23:00:00+05:30", ms: Date.parse("2026-12-20T23:00:00+05:30"), pid: 1 }]));
	const env = join(runs, "two.env");
	const fakeKey = "abcd";
	const envLines = ["GMAIL_USER=me@example.com", "MAIL_TO=me@example.com, sam@example.com", "MAIL_NAME=Akhil, Sam"];
	envLines.push(`GMAIL_APP_PASSWORD=${fakeKey}`);
	writeFileSync(env, envLines.join("\n"));
	const mails: { to: string; subject: string; html: string; text?: string }[] = [];
	const sendMail = async (m: { user: string; appPassword: string; to: string; subject: string; html: string; text?: string }) => { mails.push(m); };
	const r = await deliverBrief(night, [], [], undefined, { envFile: env, sendMail, nowMs: Date.parse("2026-12-21T07:00:00+05:30") });
	assert.deepEqual(r.map((x) => `${x.channel}:${x.sent}`), ["Slack:false", "Discord:false", "email:true"]);
	assert.deepEqual(mails.map((m) => m.to), ["me@example.com", "sam@example.com"], "one email for each person, to that person only");
	assert.ok(mails[0].html.includes("Hi Akhil, Good Morning") && mails[0].text?.includes("Hi Akhil, Good Morning"));
	assert.ok(mails[1].html.includes("Hi Sam, Good Morning") && mails[1].text?.includes("Hi Sam, Good Morning"));
	assert.ok(!mails[1].html.includes("Hi Akhil"), "Sam's email does not greet Akhil");
	assert.equal(mails[0].subject, mails[1].subject);
	const saved = readFileSync(join(night, "morning-brief.html"), "utf8");
	assert.ok(saved.includes("Hi Akhil, Good Morning") && !saved.includes("Hi Sam"), "the saved copy greets the first person only");
	delete process.env.NIGHT_DELIVER;
});