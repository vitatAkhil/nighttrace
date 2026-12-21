/**
 * Delivery: writes the Morning Brief card (morning-brief.html) and, with NIGHT_DELIVER=on, sends it to every channel that is set up:
 *   - Slack:   SLACK_WEBHOOK_URL   (an incoming webhook, https://hooks.slack.com/...)
 *   - Discord: DISCORD_WEBHOOK_URL (a channel webhook, https://discord.com/api/webhooks/...)
 *   - Email:   GMAIL_USER, GMAIL_APP_PASSWORD, MAIL_TO (Gmail with an app password); MAIL_NAME is the name in the greeting
 * Settings come from the environment, or from .env when they were added after the night started.
 * Each channel is sent once per night (delivered.json). A failure is logged and never stops the night.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { appendLog, toIsoWithTz } from "./log.js";
import { buildBrief } from "./brief.js";
import { discordPayload, slackPayload } from "./brief-chat.js";
import { briefEmailHtml } from "./brief-email.js";
import { briefSubject, briefText } from "./brief-lines.js";
import { sendGmail } from "./smtp.js";

/** What happened on one channel. */
export interface Delivery {
	channel: string;
	sent: boolean;
	reason?: string;
}

/** Options for tests: a fake fetch, another .env file, a fake email sender, a fixed time. */
export interface DeliverOptions {
	fetchFn?: typeof fetch;
	envFile?: string;
	sendMail?: typeof sendGmail;
	nowMs?: number;
}

/** KEY=VALUE lines of a .env file; a missing file is an empty map. */
export function readEnvFile(path: string): Map<string, string> {
	const values = new Map<string, string>();
	if (!existsSync(path)) return values;
	for (const raw of readFileSync(path, "utf8").split("\n")) {
		const line = raw.trim();
		const eq = line.indexOf("=");
		if (line.startsWith("#") || eq < 1) continue;
		let value = line.slice(eq + 1).trim();
		if (value.length >= 2 && (value[0] === '"' || value[0] === "'") && value.endsWith(value[0])) value = value.slice(1, -1);
		values.set(line.slice(0, eq).trim(), value);
	}
	return values;
}

/** Why a webhook setting cannot be used, or undefined when it can. */
export function webhookProblem(name: string, url: string, prefixes: string[]): string | undefined {
	if (!url) return `${name} is not set`;
	return prefixes.some((p) => url.startsWith(p)) ? undefined : `${name} does not start with ${prefixes[0]}`;
}

/** Post JSON to a webhook; an answer other than 2xx is an error. */
async function postJson(url: string, payload: object, fetchFn: typeof fetch): Promise<void> {
	const res = await fetchFn(url, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(payload),
		signal: AbortSignal.timeout(15_000),
	});
	if (!res.ok) throw new Error(`the webhook answered HTTP ${res.status}`);
}

/** Write the Morning Brief and send it to Slack, Discord and email. Never throws. */
export async function deliverBrief(nightDir: string, logLines: string[], reviewerMerged: number[], issueUrl?: string, opts: DeliverOptions = {}): Promise<Delivery[]> {
	const results: Delivery[] = [];
	try {
		const fileValues = readEnvFile(opts.envFile ?? `${process.cwd()}/.env`);
		const setting = (name: string): string => {
			const value = process.env[name];
			return value ? value : fileValues.get(name) ?? "";
		};
		const brief = { ...buildBrief(nightDir, logLines, reviewerMerged, issueUrl, opts.nowMs), name: setting("MAIL_NAME") };
		const html = briefEmailHtml(brief);
		writeFileSync(`${nightDir}/morning-brief.html`, html);
		if (process.env.NIGHT_DELIVER !== "on") return results;
		const fetchFn = opts.fetchFn ?? fetch;
		const sendMail = opts.sendMail ?? sendGmail;
		const donePath = `${nightDir}/delivered.json`;
		const done: Record<string, string> = existsSync(donePath) ? JSON.parse(readFileSync(donePath, "utf8")) : {};

		const attempt = async (channel: string, problem: string | undefined, send: () => Promise<void>) => {
			if (done[channel]) {
				results.push({ channel, sent: false, reason: "already sent this night" });
				return;
			}
			if (problem) {
				results.push({ channel, sent: false, reason: problem });
				return;
			}
			try {
				await send();
				done[channel] = toIsoWithTz(new Date());
				writeFileSync(donePath, JSON.stringify(done, null, 2));
				results.push({ channel, sent: true });
				await appendLog("Reporter", `Sent the Morning Brief to ${channel}`);
			} catch (e) {
				const reason = (e as Error).message.slice(0, 200);
				results.push({ channel, sent: false, reason });
				await appendLog("Reporter", `Could not send the Morning Brief to ${channel}: ${reason}`);
			}
		};

		const slack = setting("SLACK_WEBHOOK_URL");
		await attempt("Slack", webhookProblem("SLACK_WEBHOOK_URL", slack, ["https://hooks.slack.com/"]),
			() => postJson(slack, slackPayload(brief), fetchFn));

		const discord = setting("DISCORD_WEBHOOK_URL");
		await attempt("Discord", webhookProblem("DISCORD_WEBHOOK_URL", discord, ["https://discord.com/api/webhooks/", "https://discordapp.com/api/webhooks/"]),
			() => postJson(discord, discordPayload(brief), fetchFn));

		const user = setting("GMAIL_USER");
		const appPassword = setting("GMAIL_APP_PASSWORD").replaceAll(" ", "");
		const to = setting("MAIL_TO");
		await attempt("email", user && appPassword && to ? undefined : "GMAIL_USER, GMAIL_APP_PASSWORD and MAIL_TO are not all set",
			() => sendMail({ user, appPassword, to, subject: briefSubject(brief), html, text: briefText(brief) }));
	} catch (e) {
		results.push({ channel: "all", sent: false, reason: (e as Error).message.slice(0, 200) });
	}
	return results;
}