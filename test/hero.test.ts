/** The headline of a night's page (src/hero.ts), and the honest note a night can have (docs/site-notes.json). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hero } from "../dist/hero.js";
import { readNotes, writeSite } from "../dist/site.js";

test("hero: a big number, a sentence, and a bar with an icon and a word for each end", () => {
	const html = hero({ merged: 12, waiting: 2, gaveUp: 11, noChange: 1 }, "winston", "20 Dec 23:00 to 21 Dec 07:00.");
	assert.ok(html.includes('<div class="big">12</div>') && html.includes("<h1>fixes merged on winston in one night</h1>"));
	assert.ok(html.includes("<p>2 pull requests wait. 11 jobs were given up. 20 Dec 23:00 to 21 Dec 07:00.</p>"));
	assert.ok(html.includes("<span>✓ 12 merged</span><span>! 2 wait</span><span>✕ 11 given up</span><span>– 1 no change</span>"));
	assert.ok(html.includes('<i class="b-merged" style="flex:12"></i><i class="b-wait" style="flex:2"></i>'));
	assert.ok(!html.includes("zero") && !html.includes("honest"));
	assert.ok(hero({ merged: 1, waiting: 0, gaveUp: 0, noChange: 0 }, "", "").includes("<h1>fix merged in one night</h1><p>No pull request waits. No job was given up.</p>"));
});

test("hero: a night with no merge is grey and says so", () => {
	const html = hero({ merged: 0, waiting: 1, gaveUp: 3, noChange: 0 }, "winston", "");
	assert.ok(html.includes('class="hero zero"') && html.includes("<h1>No fix was merged this night</h1>"));
	assert.ok(html.includes("<span>– 0 merged</span><span>! 1 waits</span>") && !html.includes("b-merged"));
	assert.ok(!hero({ merged: 0, waiting: 0, gaveUp: 0, noChange: 0 }, "", "").includes("split"), "no job: no bar");
});

test("site: a night's note comes from site-notes.json, escaped; no file or no entry gives no note", async () => {
	const root = mkdtempSync(join(tmpdir(), "nighttrace-hero-"));
	for (const name of ["night-a", "night-b"]) {
		mkdirSync(join(root, "runs", name), { recursive: true });
		writeFileSync(join(root, "runs", name, "checkpoint.json"), "{}");
	}
	const page = (name: string) => readFileSync(join(root, `${name}.html`), "utf8");
	await writeSite(join(root, "runs"), root);
	assert.ok(!page("night-a").includes('class="honest"'));
	writeFileSync(join(root, "site-notes.json"), JSON.stringify({ "night-a": "Three were <b>wrong</b>.", "night-b": 7 }));
	await writeSite(join(root, "runs"), root);
	assert.ok(page("night-a").includes("</b> Three were &lt;b&gt;wrong&lt;/b&gt;.</p>") && !page("night-b").includes('class="honest"'));
	assert.ok(readNotes(join(import.meta.dirname, "..", "docs", "site-notes.json")).get("night3")?.startsWith("Not every merge was right"));
});