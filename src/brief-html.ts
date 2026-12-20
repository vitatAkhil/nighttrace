/**
 * Morning Brief as an HTML card for email: tables and inline styles, because mail apps drop most CSS.
 * Dark card, purple side bar, verified bar, 4 number tiles, the action box and the links.
 */
import { actions, footerLinks, percent, sonarText, type Brief } from "./brief.js";

const FONT = "font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;";

/** Escape &, <, > and " for HTML text and attributes. */
function esc(s: string): string {
	return s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

/** Two digits for small counts, like the card in the design: 6 becomes 06. */
function twoDigits(n: number): string {
	return String(n).padStart(2, "0");
}

/** One number tile: an icon box, the value and its label. */
function tile(icon: string, iconBg: string, iconFg: string, value: string, label: string): string {
	return `<td class="t" width="25%" style="padding:14px 10px;vertical-align:middle;"><table role="presentation" cellpadding="0" cellspacing="0"><tr>`
		+ `<td style="vertical-align:middle;"><div style="width:40px;height:40px;line-height:40px;background:${iconBg};border-radius:9px;text-align:center;${FONT}font-size:16px;font-weight:700;color:${iconFg};">${icon}</div></td>`
		+ `<td style="padding-left:12px;${FONT}"><div style="font-size:24px;font-weight:700;color:#f1f3f7;line-height:1.1;">${esc(value)}</div>`
		+ `<div style="font-size:12.5px;color:#9aa3b2;margin-top:3px;">${esc(label)}</div></td></tr></table></td>`;
}

/** The action box: amber when something waits for a person, green when nothing does. */
function actionBox(b: Brief): string {
	const a = actions(b);
	const amber = a.prUrl !== undefined || a.more !== "";
	const [bg, border, fg, title] = amber ? ["#2a2113", "#8a5a12", "#f5a524", "ACTION REQUIRED"] : ["#10261a", "#1f6b3e", "#4ade80", "ALL CLEAR"];
	const button = a.prUrl
		? `<td align="right" style="padding:14px 18px 14px 6px;vertical-align:middle;white-space:nowrap;"><a href="${esc(a.prUrl)}" style="display:inline-block;${FONT}font-size:13.5px;font-weight:700;color:#f7ecd9;border:1px solid #c98a1c;border-radius:8px;padding:9px 14px;text-decoration:none;">Review PR &#8599;</a></td>`
		: "";
	const detail = a.detail ? `<div style="font-size:13px;color:#d8ccb4;margin-top:3px;">${esc(a.detail)}</div>` : "";
	const more = a.more ? `<div style="font-size:12px;color:#b8a787;margin-top:4px;">Also: ${esc(a.more)}</div>` : "";
	return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${bg};border:1px solid ${border};border-radius:10px;"><tr>`
		+ `<td style="padding:16px 6px 16px 18px;${FONT}font-size:26px;color:${fg};vertical-align:middle;width:34px;">${amber ? "&#9888;" : "&#10003;"}</td>`
		+ `<td style="padding:14px 12px;border-left:1px solid #4a3a1a;vertical-align:middle;${FONT}">`
		+ `<div style="font-size:12.5px;font-weight:800;letter-spacing:1.4px;color:${fg};">${title}</div>`
		+ `<div style="font-size:14px;color:#efe6d6;margin-top:4px;">${esc(a.main)}</div>${detail}${more}</td>${button}</tr></table>`;
}

/** The whole email page. */
export function briefHtml(b: Brief): string {
	const pct = percent(b);
	const sep = `<td class="s" style="width:1px;background:#2b313c;"></td>`;
	const links = footerLinks(b)
		.map((l) => `<td align="center" style="padding-top:14px;"><a href="${esc(l.url)}" style="color:#c9d1dc;text-decoration:none;${FONT}font-size:13px;font-weight:600;">${esc(l.text)} &#8599;</a></td>`)
		.join("");
	return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>NightTrace Morning Brief: ${esc(b.repo)} (${esc(b.night)})</title>
<style>@media (max-width:540px){.t{display:inline-block!important;width:46%!important}.s{display:none!important}}</style></head>
<body style="margin:0;padding:28px 12px;background:#0e1015;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
<table role="presentation" width="660" cellpadding="0" cellspacing="0" style="max-width:660px;width:100%;background:#161a22;border:1px solid #2b313c;border-left:4px solid #a855f7;border-radius:12px;">
<tr><td style="padding:24px 28px 6px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
<td style="${FONT}font-size:14px;font-weight:800;letter-spacing:3px;color:#eef1f6;white-space:nowrap;">NIGHTTRACE <span style="color:#3a4150;font-weight:400;padding:0 8px;">|</span><span style="font-size:11px;font-weight:600;letter-spacing:2.2px;color:#8e97a6;">AUTONOMOUS ENGINEERING</span></td>
<td align="right"><span style="display:inline-block;${FONT}font-size:11.5px;font-weight:700;letter-spacing:.6px;color:#4ade80;background:#10261a;border:1px solid #1f6b3e;border-radius:999px;padding:6px 12px;">&#10003; RUN COMPLETED</span></td>
</tr></table>
<div style="${FONT}font-size:30px;font-weight:800;color:#f5f7fa;margin:14px 0 6px;">Morning Brief</div>
<div style="${FONT}font-size:13.5px;color:#a3abb8;">${esc(b.date)} &nbsp;·&nbsp; ${esc(b.night)} &nbsp;·&nbsp; ${esc(b.duration)} &nbsp;·&nbsp; ${esc(b.repo)} &nbsp;·&nbsp; ${b.starts} start(s)</div>
</td></tr>
<tr><td style="padding:18px 28px 4px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
<td style="${FONT}font-size:19px;font-weight:700;color:#eef1f6;white-space:nowrap;padding-right:16px;"><span style="color:#4ade80;">${b.verified} / ${b.jobs}</span> fixes verified</td>
<td width="100%" style="vertical-align:middle;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-radius:999px;background:#2a303b;"><tr><td width="${pct}%" style="height:10px;background:#22c55e;border-radius:999px;font-size:0;line-height:0;">&nbsp;</td><td style="font-size:0;line-height:0;">&nbsp;</td></tr></table></td>
<td style="${FONT}font-size:13px;color:#a3abb8;padding-left:12px;white-space:nowrap;">${pct}%</td>
</tr></table>
<div style="${FONT}font-size:11.5px;color:#7d8594;margin-top:6px;">Verified: tests passed 3 times and the SonarQube gate passed on the PR's exact commit.</div>
</td></tr>
<tr><td style="padding:10px 18px 4px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-top:1px solid #2b313c;"><tr>
${tile("!", "#2a2430", "#f0abfc", sonarText(b), "Sonar issues")}${sep}${tile("&#10003;", "#123222", "#4ade80", twoDigits(b.merged), "Fixes merged")}${sep}${tile("&lt;/&gt;", "#16243a", "#60a5fa", `${b.testsPassed}/${b.testsRun}`, "Test runs passed")}${sep}${tile("&#8644;", "#2a1d3a", "#c084fc", twoDigits(b.prs), "PRs opened")}
</tr></table></td></tr>
<tr><td style="padding:8px 20px 6px;">${actionBox(b)}</td></tr>
<tr><td style="padding:10px 20px 18px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-top:1px solid #2b313c;"><tr>${links}</tr></table></td></tr>
</table>
<div style="${FONT}font-size:11px;color:#5d6574;margin-top:12px;">Written by NightTrace from saved job state, not by a model.</div>
</td></tr></table>
</body></html>
`;
}