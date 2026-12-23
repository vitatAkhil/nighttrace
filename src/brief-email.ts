/**
 * Morning Brief as an HTML email: a dark card with a purple banner, a greeting, the numbered lines and link buttons.
 * Tables and inline styles, because mail apps drop most CSS. Icons are small PNGs from the NightTrace repo
 * (Gmail shows no SVG). On a narrow screen the banner's right side moves under the left side.
 */
import { nightLabel, shortDay } from "./brief-facts.js";
import { briefLines, emailLinks, greeting, preheader, sonarArrow, type BriefLine } from "./brief-lines.js";
import type { Brief } from "./brief.js";
import { headline, resultSentence } from "./headline.js";

const FONT = "font-family:'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif;";
const ICONS = "https://raw.githubusercontent.com/vitatAkhil/nighttrace/main/docs/email";
const TABLE = `role="presentation" cellpadding="0" cellspacing="0" border="0"`;

/** Escape &, <, > and " for HTML text and attributes. */
function esc(s: string): string {
	return s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

/** A small icon image. */
function icon(name: string, size: number): string {
	return `<img src="${ICONS}/${name}.png" width="${size}" height="${size}" alt="" style="vertical-align:-2px;border:0;">`;
}

/** One item of the banner's meta row: a purple icon and a short text. */
function metaItem(name: string, text: string): string {
	return `<span style="white-space:nowrap;">${icon(name, 12)}&nbsp;${esc(text)}</span>`;
}

/** A pill on the banner's right side. */
function pill(text: string, bg: string, border: string): string {
	return `<span style="display:inline-block;font-size:12.5px;font-weight:600;color:#ffffff;background:${bg};border:1px solid ${border};border-radius:14px;padding:3px 10px;margin:0 2px;">${esc(text)}</span>`;
}

/** The banner: logo, MORNING BRIEF, how the night went (green only when a fix was merged), the meta row, and the merged count with the Sonar and Tests pills. */
function banner(b: Brief): string {
	const meta = `${metaItem("cal", shortDay(b.morning))}&nbsp;&nbsp;&nbsp;\n${metaItem("night", nightLabel(b.night))}&nbsp;&nbsp;&nbsp;\n${metaItem("repo", b.repo)}<br>\n${metaItem("clock", b.duration.toUpperCase())}`;
	const sonar = sonarArrow(b);
	const pills = (sonar ? pill(`Sonar ${sonar}`, "#2b2163", "#7c6cf0") : "") + (b.testsRun > 0 ? pill(`Tests ${b.testsPassed}/${b.testsRun}`, "#173a43", "#4fb3bf") : "");
	const tone = b.merged > 0 ? "#3fd07a" : "#b8b8b8";
	return `<table ${TABLE} width="100%"><tr><td style="background-color:#1c1836;background-image:radial-gradient(ellipse 60% 90% at 95% 70%,rgba(126,34,206,0.55),rgba(126,34,206,0) 70%),linear-gradient(100deg,#16142e 0%,#1d1838 45%,#3b1a5e 100%);border-left:6px solid ${tone};border-radius:12px;padding:20px 22px;">
<table ${TABLE} width="100%"><tr>
<td class="nt-col" valign="middle" style="width:62%;">
<table ${TABLE}><tr>
<td valign="middle" style="padding-right:8px;"><div style="width:20px;height:20px;border-radius:5px;background-color:#8b5cf6;background-image:linear-gradient(135deg,#7c3aed,#a855f7);color:#ffffff;font-size:12px;font-weight:700;line-height:20px;text-align:center;">N</div></td>
<td valign="middle" style="font-size:13px;font-weight:700;color:#ffffff;white-space:nowrap;">NightTrace</td>
<td valign="middle" style="padding:0 9px;"><div style="width:1px;height:14px;background:rgba(255,255,255,0.35);"></div></td>
<td valign="middle" style="font-size:13px;color:#c9c6dc;white-space:nowrap;">Autonomous Engineering</td>
</tr></table>
<div style="font-size:26px;line-height:1.15;font-weight:600;letter-spacing:1.5px;padding-top:12px;white-space:nowrap;"><span style="color:#ff6fa3;text-shadow:0 0 10px rgba(255,92,150,0.45);">MORNING</span> <span style="color:#6ee7f5;text-shadow:0 0 10px rgba(56,214,240,0.45);">BRIEF</span></div>
<div style="font-size:20px;line-height:1.25;font-weight:700;color:${tone};padding-top:8px;">${headline(b.merged)}</div>
<div style="font-size:13px;line-height:1.4;color:#f1f0f7;padding-top:4px;">${resultSentence(b.waiting.length, b.gaveUp)}</div>
<div style="font-size:12px;line-height:20px;color:#d9d7e8;padding-top:10px;">${meta}</div>
</td>
<td class="nt-div" valign="middle" style="width:1px;"><div style="width:1px;height:104px;background:rgba(255,255,255,0.22);"></div></td>
<td class="nt-col nt-right" valign="middle" align="center" style="padding-left:14px;">
<div style="font-size:24px;line-height:1;font-weight:600;color:${tone};">${b.merged}</div>
<div style="font-size:11px;font-weight:600;letter-spacing:1px;color:#ffffff;padding-top:10px;">FIXES MERGED</div>
<div style="padding-top:10px;white-space:nowrap;">${pills}</div>
</td>
</tr></table>
</td></tr></table>`;
}

/** A number pill's background and text colors. */
interface Pill {
	bg: string;
	fg: string;
}

/** Plain lines take turns through these soft colors. */
const PLAIN_PILLS: Pill[] = [
	{ bg: "#d9d4ff", fg: "#2a2163" },
	{ bg: "#c9e5ff", fg: "#0b2a4a" },
	{ bg: "#ffd3e2", fg: "#5b1530" },
	{ bg: "#c4efe9", fg: "#0d3b36" },
];

/** Colors of a line's tone: its own pill (a good line is green, a warning amber), the text and the weight. */
const TONES: Record<BriefLine["tone"], { pill?: Pill; text: string; weight: string }> = {
	plain: { text: "#e3e3e6", weight: "400" },
	good: { pill: { bg: "#c2f0d2", fg: "#0f3d22" }, text: "#86efac", weight: "600" },
	warn: { pill: { bg: "#ffe1b8", fg: "#4a2c00" }, text: "#fdba74", weight: "600" },
};

/** The dotted line under each line. */
const ROW_LINE = "border-bottom:1px dotted #66676e;";

/** One line as a table row: a small number pill, then the text, with a dotted line under both. */
function lineRow(l: BriefLine, n: number, pill: Pill): string {
	const t = TONES[l.tone];
	const bold = l.tone === "plain" ? "#f2f2f4" : t.text;
	const parts = l.parts.map((p) => (p.bold ? `<b style="color:${bold};">${esc(p.text)}</b>` : esc(p.text))).join("");
	const note = l.note ? ` <span style="color:#9d9da5;">${esc(l.note)}</span>` : "";
	const link = l.link ? ` &middot; <a href="${esc(l.link.url)}" style="color:${t.text};text-decoration:underline;">${esc(l.link.text)} &#8599;</a>` : "";
	const num = String(n).padStart(2, "0");
	return `<tr><td valign="top" style="width:36px;padding:8px 0 6px;${ROW_LINE}"><span style="display:inline-block;min-width:18px;text-align:center;font-size:10.5px;font-weight:600;line-height:16px;color:${pill.fg};background:${pill.bg};border-radius:8px;padding:0 5px;">${num}</span></td>`
		+ `<td style="line-height:20px;padding:6px 0;${ROW_LINE}color:${t.text};font-weight:${t.weight};">${parts}${note}${link}</td></tr>`;
}

/** Every line as a row, numbered from 01. Plain lines take turns through the soft colors. */
function lineRows(lines: BriefLine[]): string[] {
	let plain = 0;
	return lines.map((l, i) => {
		let pill = TONES[l.tone].pill;
		if (!pill) {
			pill = PLAIN_PILLS[plain % PLAIN_PILLS.length];
			plain += 1;
		}
		return lineRow(l, i + 1, pill);
	});
}

/** The link buttons: the first one filled light blue, the others outlined; they wrap to a new row when the screen is narrow. */
function buttons(b: Brief): string {
	return emailLinks(b).map((l, i) => {
		const first = i === 0;
		const style = first ? "background:#a8d5ff;border:1px solid #a8d5ff;color:#0b1d33;" : "background:transparent;border:1px solid #5f6368;color:#e8eaed;";
		const end = first ? " &rarr;" : ` &nbsp;<span style="color:#bdc1c6;">&#8599;</span>`;
		return `<a href="${esc(l.url)}" style="display:inline-block;line-height:20px;${style}border-radius:18px;padding:6px 14px;font-weight:600;text-decoration:none;white-space:nowrap;margin-right:6px;">${icon(l.icon, 13)}&nbsp; ${esc(l.text)}${end}</a>`;
	}).join("\n");
}

/** The whole email page. */
export function briefEmailHtml(b: Brief): string {
	const hidden = `${esc(preheader(b))}${"&#847;&zwnj;&nbsp;".repeat(40)}`;
	return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark">
<title>NightTrace Morning Brief: ${esc(b.repo)} (${esc(b.night)})</title>
<style>@media (max-width:560px){.nt-col{display:block!important;width:100%!important}.nt-div{display:none!important}.nt-right{padding:16px 0 0!important;text-align:left!important}}</style></head>
<body style="margin:0;padding:0;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${hidden}</div>
<table ${TABLE} width="100%"><tr><td align="center" style="padding:24px 12px 32px;">
<table ${TABLE} width="600" style="width:100%;max-width:600px;background:#28292c;border:1px solid #3c3d41;border-radius:14px;${FONT}"><tr><td style="padding:16px;">
${banner(b)}
<table ${TABLE} width="100%"><tr><td style="padding:22px 8px 6px;font-size:13px;color:#e3e3e6;">
<div style="font-size:16px;font-weight:600;color:#ececef;padding-bottom:3px;">${esc(greeting(b))}</div>
<div style="color:#a3a3ab;padding-bottom:12px;">Here is what happened while you were asleep:</div>
<table ${TABLE} width="100%">
${lineRows(briefLines(b)).join("\n")}
</table>
</td></tr></table>
<table ${TABLE} width="100%"><tr><td style="padding:8px 8px 4px;font-size:13px;line-height:44px;">
${buttons(b)}
</td></tr></table>
<table ${TABLE} width="100%">
<tr><td style="padding:8px 8px 0;"><div style="border-top:1px solid #3c3d41;"></div></td></tr>
<tr><td style="padding:14px 8px 6px;text-align:center;font-size:12px;font-style:italic;color:#9aa0a6;">Written by NightTrace from saved job state, not by a model.</td></tr>
</table>
</td></tr></table>
</td></tr></table>
</body></html>
`;
}