/**
 * The top of a night's page: one big number, one sentence, and a bar that shows how the jobs ended. The site
 * (src/site-page.ts) and the morning report (src/agents/report.ts) use it. A night with no merge is grey and says "No fix was merged", so it never looks like
 * a good night. Every status has an icon and a word, not only a colour.
 */
import { headline, resultSentence } from "./headline.js";

/** The colours of a page, as CSS variables. */
export const COLORS = ":root{color-scheme:dark;--bg:#131313;--panel:#262626;--head:#2e2e2e;--deep:#1a1a1a;--line:#404040;--ink:#f2f2f2;--soft:#b8b8b8;--teal:#00a897;--acc:#15cbc0;--merged:#3fd07a;--wait:#ff9f2e;--quit:#ff7070;--none:#b8b8b8}";

export const HERO_STYLE: string[] = [
	".hero{display:grid;grid-template-columns:auto minmax(0,1fr);gap:6px 24px;align-items:center;padding:18px 24px;background:var(--panel);border:1px solid var(--line);border-left:6px solid var(--merged)}",
	".hero .big{font:700 76px/1 Archivo,'Open Sans','Segoe UI',sans-serif;color:var(--merged);font-variant-numeric:tabular-nums}",
	".hero h1{margin:0;font-size:28px;line-height:1.25}.hero p{margin:4px 0 0;color:var(--soft)}.hero.zero{border-left-color:var(--none)}.hero.zero .big{color:var(--none)}",
	".split{grid-column:1/-1;display:flex;gap:3px;height:14px;margin-top:8px}.b-merged{background:var(--merged)}.b-none{background:#777}",
	".b-wait{background:repeating-linear-gradient(90deg,var(--wait) 0 6px,#8a5310 6px 9px)}.b-quit{background:repeating-linear-gradient(45deg,var(--quit) 0 6px,#8c3636 6px 10px)}",
	".key{grid-column:1/-1;display:flex;flex-wrap:wrap;gap:4px 18px;font-size:14px;color:var(--soft)}",
	".hero .honest{grid-column:1/-1;margin-top:6px;padding:8px 12px;background:#3a2a12;border:1px solid #8a6330;color:var(--ink)}",
	"@media(max-width:720px){.hero{padding:16px;gap:4px 14px}.hero .big{font-size:54px}.hero h1{font-size:21px}}",
];

/** Text made safe for a page. */
export function esc(text: unknown): string {
	return String(text ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

/** How the jobs of a night ended, counted. */
export interface Results {
	merged: number;
	waiting: number;
	gaveUp: number;
	noChange: number;
}

/** The parts of the bar that are not empty: the colour, how many, and the words with their icon. */
function parts(r: Results): { tone: string; n: number; words: string }[] {
	return [
		{ tone: "merged", n: r.merged, words: `✓ ${r.merged} merged` },
		{ tone: "wait", n: r.waiting, words: `! ${r.waiting} ${r.waiting === 1 ? "waits" : "wait"}` },
		{ tone: "quit", n: r.gaveUp, words: `✕ ${r.gaveUp} given up` },
		{ tone: "none", n: r.noChange, words: `– ${r.noChange} no change` },
	].filter((part) => part.n > 0);
}

/** The headline without its number: "fixes merged on winston in one night" or "No fix was merged this night". */
function title(merged: number, project: string): string {
	if (merged === 0) return `${headline(0)} this night`;
	const where = project === "" ? "" : ` on ${project}`;
	return `${merged === 1 ? "fix" : "fixes"} merged${where} in one night`;
}

/** The headline block. "more" ends the sentence, such as the hours of the night. "note" is an honest word about the night, or "". */
export function hero(r: Results, project: string, more: string, note = ""): string {
	const bar = parts(r);
	const words = bar.map((part) => part.words);
	if (r.merged === 0) words.unshift("– 0 merged");
	const pieces = bar.map((part) => `<i class="b-${part.tone}" style="flex:${part.n}"></i>`).join("");
	return [
		`<section class="hero${r.merged === 0 ? " zero" : ""}" aria-label="Result of the night"><div class="big">${r.merged}</div>`,
		`<div><h1>${esc(title(r.merged, project))}</h1><p>${esc(`${resultSentence(r.waiting, r.gaveUp)} ${more}`.trim())}</p></div>`,
		note === "" ? "" : `<p class="honest"><b>! Please note.</b> ${esc(note)}</p>`,
		pieces === "" ? "" : `<div class="split" role="img" aria-label="${esc(words.join(", "))}">${pieces}</div>`,
		`<div class="key">${words.map((word) => `<span>${esc(word)}</span>`).join("")}</div></section>`,
	].join("");
}
