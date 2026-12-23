/** The Morning Brief is honest: a pull request that waits for the gate is named, and a night with no merge says so. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { actions, buildBrief } from "../dist/brief.js";
import { discordPayload, slackPayload } from "../dist/brief-chat.js";
import { briefEmailHtml } from "../dist/brief-email.js";
import { briefLines, briefSubject, briefText } from "../dist/brief-lines.js";
import { headline, resultSentence } from "../dist/headline.js";

process.env.TARGET_REPO = "example/repo";

function brief(...statuses: string[]) {
	const night = mkdtempSync(join(tmpdir(), "nighttrace-headline-"));
	mkdirSync(join(night, "jobs"));
	statuses.forEach((status, i) => writeFileSync(join(night, "jobs", `j${i}.job.json`), JSON.stringify({ id: `j${i}`, title: `Job ${i}`, status, riskScore: 10, prNumber: 13 + i })));
	return buildBrief(night, [], [], undefined, Date.parse("2026-12-22T12:00:00+05:30"));
}

test("brief: a pull request that waits for the gate needs a person, in every channel", () => {
	const b = brief("waits-for-gate", "gave-up");
	assert.deepEqual(b.waiting, [{ pr: 13, risk: 10, title: "Job 0", reason: "gate" }]);
	assert.ok(briefSubject(b).endsWith("1 PR needs you"));
	for (const text of [briefText(b), briefEmailHtml(b), JSON.stringify(slackPayload(b))]) {
		assert.ok(text.includes("Needs you: 1 pull request waits for SonarQube's gate") && text.includes("/pull/13"));
		assert.ok(!text.includes("nothing this morning"));
	}
	assert.ok(JSON.stringify(discordPayload(b)).includes("PR #13 waits for SonarQube's quality gate: it has not passed yet."));
	const both = brief("waits-for-gate", "ready-for-review", "waits-for-gate");
	assert.equal(briefLines(both)[1].parts[0].text, "Needs you: 1 pull request to approve, 2 pull requests wait for SonarQube's gate");
	assert.ok(actions(both).main.startsWith("PR #14 waits for your review"), "the one a person can approve comes first");
	assert.deepEqual([briefLines(b)[1].tone, briefLines(brief("merged"))[1].tone], ["warn", "plain"]);
});

test("email: the headline is green when a fix was merged and grey when none was", () => {
	assert.equal(resultSentence(0, 1), "No pull request waits. 1 job was given up.");
	assert.equal(headline(1), "1 fix merged");
	const none = briefEmailHtml(brief("gave-up", "gave-up"));
	assert.ok(none.includes(">No fix was merged</div>") && none.includes("2 jobs were given up.") && !none.includes("#3fd07a"));
	const some = briefEmailHtml(brief("merged", "merged"));
	assert.ok(some.includes(">2 fixes merged</div>") && some.includes("border-left:6px solid #3fd07a") && !some.includes("No fix was merged"));
});
