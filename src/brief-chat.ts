/**
 * Morning Brief for chat: a Discord embed and a Slack Block Kit message, from the same facts as the email card.
 */
import { actions, footerLinks, percent, sonarText, type Brief } from "./brief.js";

/** The Discord webhook message: one embed with a purple side bar, the numbers as fields and the links. */
export function discordPayload(b: Brief): object {
	const a = actions(b);
	const action = [a.prUrl ? `[${a.main}](${a.prUrl})` : a.main, a.detail, a.more].filter(Boolean).join("\n");
	return {
		username: "NightTrace",
		allowed_mentions: { parse: [] },
		embeds: [{
			title: `Morning Brief: ${b.repo} (${b.night})`,
			url: b.links.brief ?? b.links.prs,
			color: 0xa855f7,
			description: `${b.date} · ${b.duration} · ${b.starts} start(s)\n**${b.verified} / ${b.jobs} fixes verified** (${percent(b)}%)`,
			fields: [
				{ name: "Sonar issues", value: sonarText(b), inline: true },
				{ name: "Fixes merged", value: String(b.merged), inline: true },
				{ name: "Test runs passed", value: `${b.testsPassed}/${b.testsRun}`, inline: true },
				{ name: "PRs opened", value: String(b.prs), inline: true },
				{ name: "Action required", value: action.slice(0, 1000) },
				{ name: "Links", value: footerLinks(b).map((l) => `[${l.text}](${l.url})`).join(" · ") },
			],
			footer: { text: "NightTrace · written from saved job state, not by a model" },
		}],
	};
}

/** Text for Slack: &, < and > escaped. */
function slackText(s: string): string {
	return s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/** The Slack webhook message: Block Kit header, the numbers, the action and the links. */
export function slackPayload(b: Brief): object {
	const a = actions(b);
	const main = a.prUrl ? `<${a.prUrl}|${slackText(a.main)}>` : slackText(a.main);
	const action = [main, slackText(a.detail), slackText(a.more)].filter(Boolean).join("\n");
	const field = (name: string, value: string) => ({ type: "mrkdwn", text: `*${name}*\n${slackText(value)}` });
	return {
		text: `NightTrace Morning Brief: ${b.repo} (${b.night}): ${b.verified}/${b.jobs} fixes verified`,
		blocks: [
			{ type: "header", text: { type: "plain_text", text: `NightTrace Morning Brief: ${b.night}` } },
			{ type: "context", elements: [{ type: "mrkdwn", text: slackText(`${b.repo} · ${b.date} · ${b.duration} · ${b.starts} start(s)`) }] },
			{ type: "section", text: { type: "mrkdwn", text: `*${b.verified} / ${b.jobs} fixes verified* (${percent(b)}%)` } },
			{ type: "section", fields: [field("Sonar issues", sonarText(b)), field("Fixes merged", String(b.merged)), field("Test runs passed", `${b.testsPassed}/${b.testsRun}`), field("PRs opened", String(b.prs))] },
			{ type: "section", text: { type: "mrkdwn", text: `:warning: *Action required*\n${action}` } },
			{ type: "context", elements: [{ type: "mrkdwn", text: footerLinks(b).map((l) => `<${l.url}|${l.text}>`).join(" · ") }] },
		],
	};
}