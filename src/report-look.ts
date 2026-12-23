/**
 * The look of the morning report page (src/agents/report.ts): the site's colours and its headline, as plain CSS.
 * The page stays one file: no script, no font and no picture from outside.
 */
import { COLORS, HERO_STYLE } from "./hero.js";

export const REPORT_STYLE: string[] = [
	COLORS,
	"*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 'Open Sans','Segoe UI',Roboto,Helvetica,Arial,sans-serif;overflow-wrap:anywhere}",
	"a{color:var(--acc)}.bar{display:flex;align-items:baseline;gap:12px;padding:12px 18px;background:var(--deep);border-bottom:1px solid var(--line);color:var(--soft)}",
	".brand{font-size:22px;font-weight:700;color:#fff}.brand i{font-style:normal;color:var(--acc)}",
	"main{display:grid;gap:14px;max-width:960px;margin:0 auto;padding:14px}",
	".body{padding:16px 24px 20px;background:var(--panel);border:1px solid var(--line)}.body p{margin:0 0 10px}.body p:empty,.body li+br{display:none}",
	".body h2{margin:18px -24px 12px;padding:10px 24px;font-size:16px;background:var(--head);border-block:1px solid var(--line)}",
	".body h2::before{content:'';display:inline-block;width:10px;height:10px;margin-right:10px;background:var(--teal)}",
	".body li{margin:0 0 6px 18px}",
	...HERO_STYLE,
	"@media(max-width:720px){main{padding:10px;gap:10px}.body{padding:14px 16px}.body h2{margin-inline:-16px;padding-inline:16px}}",
];