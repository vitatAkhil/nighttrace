/**
 * The site (src/site.ts, src/site-page.ts): static pages about the published nights.
 *   - text from a run file is escaped, and the facts in the page cannot end their block or start a tag
 *   - a night's page shows its totals, the list of nights and the table of all nights
 *   - npm run site writes one page per night, and the front page is the newest night
 *   - a pull request merged in a later night gets the title its own night gave it
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { readNights, writeSite } = await import("../dist/site.js");
const { dataBlock, emptyPage, page, shifts } = await import("../dist/site-page.js");
const { esc } = await import("../dist/hero.js");
const { CLIENT, STYLE } = await import("../dist/site-assets.js");

const root = mkdtempSync(join(tmpdir(), "nighttrace-site-"));
const runs = join(root, "runs");
const ATTACK = 'Fix <script>alert(1)</script> & "quotes"';

/** A night in the runs folder: its jobs and the Reviewer's decisions. */
function night(name: string, jobs: Record<string, unknown>[], reviews: Record<string, string> = {}): void {
	const dir = join(runs, name);
	mkdirSync(join(dir, "jobs"), { recursive: true });
	writeFileSync(join(dir, "checkpoint.json"), "{}");
	writeFileSync(join(dir, "reviews.json"), JSON.stringify(reviews));
	for (const job of jobs) writeFileSync(join(dir, "jobs", `${String(job.id)}.job.json`), JSON.stringify({ kind: "package-update", ...job }));
}

test("site: text from a run file is escaped, and the facts in a page cannot start a tag", async () => {
	assert.equal(esc(ATTACK), "Fix &lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;quotes&quot;");
	assert.equal(esc(undefined), "");
	assert.equal(esc("it's"), "it&#39;s");
	night("night-a", [
		{ id: "a", status: "ready-for-review", title: ATTACK, prNumber: 1, prUrl: "https://github.com/example/winston/pull/1", holdReason: "</script><script>alert(2)</script>" },
		{ id: "b", status: "merged", title: "Update ms from 2.0.0 to 2.1.0", prNumber: 2, prUrl: "https://github.com/example/winston/pull/2" },
		{ id: "c", status: "gave-up", title: "Update c8 from 9.0.0 to 12.0.0", gaveUpReason: "npm install failed" },
	]);
	const [data] = await readNights(runs);
	const block = dataBlock(data);
	assert.equal(block.includes("<"), false);
	assert.equal(JSON.parse(block).cards.find((card: { key: string }) => card.key === "a").title, ATTACK);
	const html = page(data);
	assert.ok(html.startsWith("<!DOCTYPE html>") && html.endsWith("</body></html>"));
	assert.equal(html.includes("<script>alert"), false);
	assert.equal(html.split("<script").length, 3);
});

test("site: a night's page shows its totals, the list of nights and the table of all nights", async () => {
	const [data] = await readNights(runs);
	const html = page(data);
	assert.ok(html.includes("<title>NightTrace, night-a</title>"));
	assert.ok(html.includes('<div class="big">1</div><div><h1>fix merged on winston in one night</h1><p>1 pull request waits. 1 job was given up.</p>'));
	assert.ok(html.includes('<div class="acc"><b>3</b>jobs</div><div class="merged"><b>1</b>merged</div><div class="wait"><b>1</b>needs a person</div><div class="quit"><b>1</b>given up</div>'));
	assert.ok(html.includes('<option value="night-a" selected>night-a: winston</option>'));
	assert.ok(html.includes('<tr class="now"><td><a href="night-a.html">night-a</a></td><td>3</td><td class="merged">1</td><td class="wait">1</td><td class="quit">1</td></tr>'));
	assert.equal(html.includes("<tfoot>"), false);
	assert.equal(html.includes('data-log="map"'), false);
	assert.ok(html.includes('Run files</a> · Read from the saved run files, not live'));
	assert.ok(html.includes(STYLE[0]) && html.includes(CLIENT[0]));
	const full = page({ ...data, sealed: true, map: ["winston is written in JavaScript."], totals: { ...data.totals, jobs: 1, person: 2, kills: 1, passed: 1, checked: 2 } });
	assert.ok(full.includes("Run files</a> (sealed)") && full.includes('data-log="map"'));
	assert.ok(full.includes('<div class="acc"><b>1</b>job</div>') && full.includes("<b>2</b>need a person</div>") && full.includes("<b>1</b>crash test</div>"));
	assert.ok(full.includes('<div class="quit"><b>1/2</b>proof checks</div>'));
	const both = shifts([data, { ...data, id: "night-b", label: "Night b" }], "night-b");
	assert.ok(both.indexOf("night-b.html") < both.indexOf("night-a.html"));
	assert.ok(both.includes('<tfoot><tr><td>All 2 nights</td><td>6</td><td class="merged">2</td>'));
	assert.ok(emptyPage().includes("No night is published yet."));
});

test("site: npm run site writes one page per night, and the front page is the newest night", async () => {
	night("night-b", [{ id: "d", status: "merged", title: "Update ms from 2.1.0 to 2.1.3", prNumber: 4, prUrl: "https://github.com/example/winston/pull/4" }], { 1: "merge" });
	night("bad name", []);
	const out = join(root, "out");
	assert.deepEqual(await writeSite(runs, out), ["index.html", "night-a.html", "night-b.html"]);
	const index = readFileSync(join(out, "index.html"), "utf8");
	assert.equal(index, readFileSync(join(out, "night-b.html"), "utf8"));
	assert.ok(index.includes('<option value="night-b" selected>') && index.includes('<option value="night-a">'));
	assert.ok(index.includes("All 2 nights"));
	// Pull request 1 was opened in night-a and merged in night-b: it keeps its title
	const nights = await readNights(runs);
	const older = nights[1].cards.find((card: { key: string }) => card.key === "pr-1");
	assert.deepEqual([older.kind, older.title], ["merged", ATTACK]);
	assert.deepEqual(await writeSite(join(root, "no-runs"), join(root, "none")), ["index.html"]);
	assert.ok(readFileSync(join(root, "none", "index.html"), "utf8").includes("No night is published yet."));
	rmSync(root, { recursive: true, force: true });
});