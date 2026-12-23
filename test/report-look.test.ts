/** The morning report page has the site's look: the headline, the result bar, and everything the Markdown report says. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const runs = mkdtempSync(join(tmpdir(), "nighttrace-look-"));
process.env.NIGHTTRACE_RUNS_DIR = runs;
process.env.TARGET_REPO = "example/winston";
const { createReportTool } = await import("../dist/agents/report.js");

async function report(name: string, ...statuses: string[]): Promise<string> {
	const night = join(runs, name);
	mkdirSync(join(night, "jobs"), { recursive: true });
	statuses.forEach((status, i) => writeFileSync(join(night, "jobs", `j${i}.job.json`), JSON.stringify({ id: `j${i}`, title: `Job ${i}`, status, prNumber: i + 1, gaveUpReason: "npm install failed" })));
	await createReportTool(night).execute({ target: ".", roundsCompleted: 2, hoursWorked: "6.6" });
	return readFileSync(join(night, "morning-report.html"), "utf8");
}

test("report page: the headline, the sentence and the bar, then the whole report", async () => {
	const html = await report("good", "merged", "merged", "waits-for-gate", "ready-for-review", "gave-up", "already-fixed");
	assert.ok(html.includes('<div class="big">2</div><div><h1>fixes merged on winston in one night</h1>'));
	assert.ok(html.includes("<p>2 pull requests wait. 1 job was given up. Hours worked: 6.6.</p>"));
	assert.ok(html.includes("<span>✓ 2 merged</span><span>! 2 wait</span><span>✕ 1 given up</span><span>– 1 no change</span>"));
	for (const part of ["Waits for you", "Merged", "No change made", "What went wrong", "Numbers", "Next night"]) assert.ok(html.includes(`<h2>${part}</h2>`), part);
	assert.ok(html.includes("2 merged, 2 wait for you, 1 gave up") && html.includes("Morning Report</header>"));
	assert.equal(html.split("<h1>").length, 2, "one main heading");
});

test("report page: a night with no merge is grey, and the page loads nothing from outside", async () => {
	const html = await report("bad", "gave-up");
	assert.ok(html.includes('class="hero zero"') && html.includes("<h1>No fix was merged this night</h1>"));
	for (const part of ["<script", "<link", "<img", "url("]) assert.ok(!html.includes(part), part);
});