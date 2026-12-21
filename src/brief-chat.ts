/**
 * Morning Brief for chat: a Discord embed, and a Slack Block Kit message with the same short lines as the email.
 */
import { actions, footerLinks, percent, sonarText, type Brief } from "./brief.js";
import { nightLabel, shortDay } from "./brief-facts.js";
import { briefLines, briefSubject, emailLinks, greeting, type BriefLine } from "./brief-lines.js";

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

/** One short line for Slack: bold parts in *stars*, a green or orange square for the gate and "Needs you" lines, the link at the end. */
function slackLine(l: BriefLine): string {
	const mark = { plain: "•", good: ":large_green_square:", warn: ":large_orange_square:" }[l.tone];
	const parts = l.parts.map((p) => (p.bold ? `*${slackText(p.text)}*` : slackText(p.text))).join("");
	const note = l.note ? ` ${slackText(l.note)}` : "";
	const link = l.link ? ` · <${l.link.url}|${slackText(l.link.text)}>` : "";
	return `${mark} ${parts}${note}${link}`;
}

/** The Slack webhook message: a header, the day and repo, the greeting, the same short lines as the email, and the links. */
export function slackPayload(b: Brief): object {
	return {
		text: briefSubject(b),
		blocks: [
			{ type: "header", text: { type: "plain_text", text: "NightTrace · Morning Brief" } },
			{ type: "context", elements: [{ type: "mrkdwn", text: slackText(`${shortDay(b.morning)} · ${nightLabel(b.night)} · ${b.repo} · ${b.duration}`) }] },
			{ type: "section", text: { type: "mrkdwn", text: `*${slackText(greeting(b))}*\nHere is what happened while you were asleep:` } },
			{ type: "section", text: { type: "mrkdwn", text: briefLines(b).map(slackLine).join("\n") } },
			{ type: "context", elements: [{ type: "mrkdwn", text: emailLinks(b).map((l) => `<${l.url}|${slackText(l.text)}>`).join(" · ") }] },
		],
	};
}