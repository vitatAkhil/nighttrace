/**
 * The site (src/site.ts): static pages about the published nights.
 *   - a job's result comes from its own status and the Reviewer's decision on its pull request
 *   - text from a run file is escaped, and only a link to github.com becomes a link
 *   - the night page shows the strip, the repo map, every job and the checks of npm run verify
 *   - the front page adds the nights up
 *   - npm run site writes one page per night and the front page
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { count, esc, indexPage, nightPage, outcomeOf, proofText, readJobs, readNight, safeLink, steps, strip, writeSite } = await import("../dist/site.js");

const root = mkdtempSync(join(tmpdir(), "nighttrace-site-"));
const ATTACK = 'Fix <script>alert(1)</script> & "quotes"';

/** A night of four jobs in a runs folder. */
function night(name: string): string {
	const dir = join(root, "runs", name);
	mkdirSync(join(dir, "jobs"), { recursive: true });
	writeFileSync(join(dir, "checkpoint.json"), "{}");
	const job = (id: string, more: Record<string, unknown>) => writeFileSync(join(dir, "jobs", `${id}.job.json`), JSON.stringify({ id, kind: "issue-fix", title: `Job ${id}`, rounds: [{}, {}], ...more }));
	job("a-merged", { status: "merged", prNumber: 1, prUrl: "https://github.com/example/winston/pull/1" });
	job("b-reviewed", { status: "ready-for-review", prNumber: 2, prUrl: "https://github.com/example/winston/pull/2" });
	job("c-waiting", { status: "ready-for-review", prNumber: 3, prUrl: "javascript:alert(1)", holdReason: "the fix also changes tests", title: ATTACK });
	job("d-gave-up", { status: "gave-up", gaveUpReason: "needs Node 20+, but the project supports Node 12", rounds: [] });
	// An older card of the same job loses against its .job.json file, and Tirion's own files are not jobs
	writeFileSync(join(dir, "jobs", "a-merged.json"), JSON.stringify({ id: "a-merged", status: "pending", title: "old" }));
	writeFileSync(join(dir, "jobs", "a-merged.tirion.1.json"), JSON.stringify({ id: "x", status: "merged" }));
	writeFileSync(join(dir, "jobs", "broken.json"), "{");
	writeFileSync(join(dir, "reviews.json"), JSON.stringify({ 2: "merge" }));
	return dir;
}

test("site: a job's result comes from its status and the Reviewer's decision", () => {
	assert.equal(outcomeOf("merged", undefined), "merged");
	assert.equal(outcomeOf("ready-for-review", "merge"), "merged");
	assert.equal(outcomeOf("ready-for-review", "close"), "closed");
	assert.equal(outcomeOf("ready-for-review", "keep"), "waiting");
	assert.equal(outcomeOf("waits-for-gate", undefined), "waiting");
	assert.equal(outcomeOf("gave-up", undefined), "gave up");
	assert.equal(outcomeOf("already-fixed", undefined), "already fixed");
	assert.equal(outcomeOf("pending", undefined), "other");
	const jobs = readJobs(night("night-a"));
	assert.deepEqual(jobs.map((job: { id: string; outcome: string; rounds: number }) => [job.id, job.outcome, job.rounds]), [["a-merged", "merged", 2], ["b-reviewed", "merged", 2], ["c-waiting", "waiting", 2], ["d-gave-up", "gave up", 0]]);
	assert.equal(jobs[3].reason, "needs Node 20+, but the project supports Node 12");
	assert.deepEqual(readJobs(join(root, "no-such-night")), []);
});

test("site: text from a run file is escaped, and only a link to github.com becomes a link", () => {
	assert.equal(esc(ATTACK), "Fix &lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;quotes&quot;");
	assert.equal(esc(undefined), "");
	assert.equal(esc("it's"), "it&#39;s");
	assert.equal(safeLink("https://github.com/example/winston/pull/1"), "https://github.com/example/winston/pull/1");
	for (const bad of ["javascript:alert(1)", "http://github.com/x", "https://github.com.evil.example/x", "https://github.com/a b", undefined]) assert.equal(safeLink(bad), undefined, String(bad));
	assert.equal(readJobs(join(root, "runs", "night-a"))[2].prUrl, undefined);
});

test("site: the night page shows the strip, the repo map, every job and the checks", async () => {
	const view = await readNight(join(root, "runs"), "night-a");
	assert.equal(view.repo, "example/winston");
	assert.deepEqual([count(view, "merged"), count(view, "waiting"), count(view, "gave up"), view.sealed, view.map], [2, 1, 1, false, undefined]);
	assert.ok(view.checks.length > 0);
	const html = nightPage(view);
	assert.ok(html.startsWith("<!DOCTYPE html>"));
	assert.equal(html.includes("<script"), false);
	assert.equal(html.includes("javascript:"), false);
	assert.ok(html.includes("Fix &lt;script&gt;alert(1)&lt;/script&gt;"));
	assert.ok(html.includes('<a href="https://github.com/example/winston/pull/1">#1</a>'));
	assert.ok(html.includes("needs Node 20+, but the project supports Node 12"));
	assert.ok(html.includes("the fix also changes tests"));
	assert.ok(html.includes("This night was run before NightTrace made a repo map"));
	assert.ok(html.includes("Its run files are not sealed."));
	assert.ok(html.includes(`Proof: ${proofText(view.checks)} checks passed`));
	assert.ok(html.includes("no model wrote it"));

	const drawn = strip(view);
	assert.ok(drawn.startsWith("<svg") && drawn.includes("1 OF 4") && drawn.includes("4 OF 4"));
	assert.ok(drawn.includes("1 left for a person, 1 given"));
	assert.ok(drawn.includes("no kill"));
	assert.ok(steps(view).includes("<b>Fixer</b><u>6</u>Tirion rounds") && steps(view).includes("<b>Checker</b><u>3</u>pull requests"));
	assert.ok(strip({ ...view, checks: [{ night: "night-a", name: "pull the plug", result: "PASS", detail: "" }] }).includes("and it carried on"));

	const map = { name: "winston", description: "", language: "JavaScript", node: ">= 12.0.0", testCommand: "jest", testTool: "jest", dependencies: 2, devDependencies: 3, codeFiles: 6, testFiles: 3, mayChange: 7, folders: [{ name: "lib", code: 3, tests: 0, mayChange: 3 }], tests: [] };
	const mapped = nightPage({ ...view, map, sealed: true });
	assert.ok(mapped.includes("winston is written in JavaScript and supports Node &gt;= 12.0.0. Its tests run with jest."));
	assert.ok(mapped.includes("<tr><td>lib</td><td>3</td><td>0</td><td>3</td></tr>"));
	assert.ok(mapped.includes("Its run files are sealed with SHA-256 sums."));
	assert.equal(proofText([{ result: "PASS" }, { result: "SKIP" }, { result: "FAIL" }, { result: "PASS" }]), "2 of 3");
});

test("site: the front page adds the nights up, and npm run site writes one page per night", async () => {
	night("night-b");
	const out = join(root, "out");
	assert.deepEqual(await writeSite(join(root, "runs"), out), ["index.html", "night-a.html", "night-b.html"]);
	const index = readFileSync(join(out, "index.html"), "utf8");
	assert.ok(index.includes('<b class="">2</b>nights published'));
	assert.ok(index.includes('<b class="">8</b>jobs tried'));
	assert.ok(index.includes('<b class="good">4</b>merged'));
	assert.ok(index.includes('<a href="night-b.html">night-b</a>'));
	assert.ok(index.includes("example/winston"));
	const second = readFileSync(join(out, "night-b.html"), "utf8");
	assert.ok(second.includes('<a class="night on" href="night-b.html"><b>night-b</b>') && second.includes('<a class="night" href="night-a.html"><b>night-a</b>'));
	assert.ok(indexPage([]).includes('<b class="">0</b>nights published'));
	rmSync(root, { recursive: true, force: true });
});
