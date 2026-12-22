/**
 * Omega's secret redaction on everything NightTrace writes or sends (src/redact.ts).
 *   - the shapes Omega knows, our three own shapes and this night's own secret values become "[redacted]"
 *   - ordinary text, also text about tokens and settings, comes back unchanged
 *   - the own values come from settings with a secret name, in the environment and in a .env file
 *   - a gh call has its title, body and comment redacted and nothing else; the Morning Brief is redacted text by text
 *   - the night log never holds a secret of the night
 *   - verify fails when a run file holds something that looks like a secret, and names the file, not the value
 * Every token and every secret setting here is put together while the test runs, so no secret-shaped text is in this
 * file. (Tirion masks such text in its own tool calls, and would not write it.)
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "nighttrace-redact-"));
process.env.NIGHTTRACE_RUNS_DIR = join(root, "log");
const OWN = ["night", "own", "value", "4711"].join("-");
process.env.NIGHT_TEST_TOKEN = OWN;
const { REDACTED, checkNoSecrets, ownValues, redact, redactArgs, redactDeep, secretValues } = await import("../dist/redact.js");
const { appendLog } = await import("../dist/log.js");

const GITHUB = "ghp_" + "a1B2".repeat(9);
const SONAR = "sqp_" + "0123456789abcdef".repeat(2) + "01234567";
const SLACK = ["https:", "", "hooks.slack.com", "services", "T00000000", "B00000000", "abcdefghij"].join("/");
const NPM = "npm_" + "x9Y8".repeat(9);
const VALUE = ["abcdefgh", "12345678"].join("");
const pair = (name: string, value: string) => [name, value].join("=");
const BEARER = ["Authorization:", "Bearer", VALUE].join(" ");
const LOGIN = ["sam", "passw0rd99"].join(":");

test("redact: the shapes Omega knows, our own shapes and the night's own values become [redacted]", () => {
	assert.equal(REDACTED, "[redacted]");
	assert.equal(redact(`push failed for ${GITHUB} on the fork`, []), "push failed for [redacted] on the fork");
	assert.equal(redact(`the scanner said ${pair("SONAR_TOKEN", VALUE)} is not valid`, []), `the scanner said ${pair("SONAR_TOKEN", REDACTED)} is not valid`);
	assert.equal(redact(`curl -H '${BEARER}' failed`, []).includes(VALUE), false);
	assert.equal(redact(`fatal: could not read from https://${LOGIN}@example.com/repo.git`, []), `fatal: could not read from https://${REDACTED}@example.com/repo.git`);
	assert.equal(redact(`sonar: ${SONAR} was refused`, []), "sonar: [redacted] was refused");
	assert.equal(redact(`POST ${SLACK} answered HTTP 404`, []), "POST [redacted] answered HTTP 404");
	assert.equal(redact(`npm said ${NPM} has expired`, []), "npm said [redacted] has expired");
	assert.equal(redact("the mail server refused the login with plainvalue-4711", ["plainvalue-4711"]), "the mail server refused the login with [redacted]");
	assert.equal(redact("the mail server refused the login with plainvalue-4711", []), "the mail server refused the login with plainvalue-4711");
});

test("redact: ordinary text comes back unchanged, also text about tokens and settings", () => {
	for (const text of [
		"sonar-AaKUA: fix completed in round 1",
		"Local model: 636,396 tokens in 32 requests, $0 (no job went over its budget of 1,000,000 tokens)",
		"SONAR_TOKEN is not set",
		`${pair("NIGHT_SECRET_SCAN", "off")} leaves the scan out`,
		"MODEL_NAME=qwen3-coder:latest",
		"npm install failed: @babel/cli@8.1.8 needs @babel/core@^8.0.0",
		"https://github.com/vitatAkhil/nighttrace/pull/66",
		"commit a730e57d2c4b1f6e8a9b0c1d2e3f4a5b6c7d8e9f",
	]) assert.equal(redact(text, []), text);
});

test("redact: the own values come from settings with a secret name, in the environment and in a .env file", () => {
	const env = Object.fromEntries([["SONAR_TOKEN", "environment-value-1"], ["SONAR_PROJECT_KEY", "vitatAkhil_nightcrew"], ["MODEL_NAME", "qwen3-coder:latest"], ["GH_TOKEN", "short"], ["EMPTY_TOKEN", ""], ["NOT_SET_SECRET", undefined]]);
	const file = ["# a comment", pair("SLACK_WEBHOOK_URL", "'file-value-22222'"), pair("GMAIL_APP_PASSWORD", "abcd efgh ijkl mnop"), pair("MAIL_TO", "sam@example.com"), "no equals sign", ["my_api_key", '"file-value-3"'].join(" = ")].join(String.fromCharCode(10));
	assert.deepEqual(secretValues(env, file), ["abcd efgh ijkl mnop", "environment-value-1", "abcdefghijklmnop", "file-value-22222", "file-value-3"]);
	assert.deepEqual(secretValues({}), []);
	assert.ok(ownValues().includes(OWN));
	assert.equal(redact(`the scanner printed ${OWN} in its error`), "the scanner printed [redacted] in its error");
});

test("redact: a gh call has its title, body and comment redacted, and the Morning Brief every text in it", () => {
	const args = ["pr", "comment", "13", "--repo", "sam/winston", "--body", `Tests failed: ${GITHUB}`, "--title", `fix ${SONAR}`, "--comment", OWN, GITHUB];
	assert.deepEqual(redactArgs(args), ["pr", "comment", "13", "--repo", "sam/winston", "--body", "Tests failed: [redacted]", "--title", "fix [redacted]", "--comment", "[redacted]", GITHUB]);
	assert.deepEqual(redactArgs(["--body"]), ["--body"]);

	const brief = { name: "Sam", merged: 2, ok: true, nothing: null, lines: [`gave up: ${NPM}`, "3 fixes merged"], first: { title: `login ${OWN}`, url: "https://github.com/sam/winston/pull/13" } };
	assert.deepEqual(redactDeep(brief), { name: "Sam", merged: 2, ok: true, nothing: null, lines: ["gave up: [redacted]", "3 fixes merged"], first: { title: "login [redacted]", url: "https://github.com/sam/winston/pull/13" } });
});

test("redact: the night log never holds a secret of the night", async () => {
	await appendLog("Checker", `sonar-1: push failed: remote said ${GITHUB} and ${OWN}`);
	await appendLog("Fixer", "sonar-1: fix completed in round 1");
	const log = readFileSync(join(root, "log", "night-shift.log"), "utf8");
	assert.equal(log.includes(GITHUB), false);
	assert.equal(log.includes(OWN), false);
	assert.ok(log.includes("Checker, sonar-1: push failed: remote said [redacted] and [redacted]"));
	assert.ok(log.includes("Fixer, sonar-1: fix completed in round 1"));
});

test("redact: verify fails when a run file holds something that looks like a secret, and names the file only", () => {
	const dir = join(root, "night-files");
	mkdirSync(join(dir, "jobs"), { recursive: true });
	writeFileSync(join(dir, "state.json"), JSON.stringify({ rounds: 12 }));
	writeFileSync(join(dir, "jobs", "sonar-1.json"), JSON.stringify({ status: "merged", error: "none" }));
	const good = checkNoSecrets("night-files", dir, []);
	assert.deepEqual([good.name, good.result, good.detail], ["No secrets in the run files", "PASS", "2 run file(s) read: Omega's secret redaction would change none of them"]);
	assert.equal(checkNoSecrets("no-night", join(root, "no-night"), []).detail, "0 run file(s) read: Omega's secret redaction would change none of them");

	writeFileSync(join(dir, "jobs", "sonar-2.json"), JSON.stringify({ error: `push failed: ${GITHUB}` }));
	writeFileSync(join(dir, "note.txt"), "the login was plainvalue-4711");
	writeFileSync(join(dir, "big.bin", ), `${SONAR} `.repeat(80000));
	const bad = checkNoSecrets("night-files", dir, ["plainvalue-4711"]);
	assert.deepEqual([bad.result, bad.detail], ["FAIL", "4 run file(s) read: something that looks like a secret is in jobs/sonar-2.json, note.txt"]);
	assert.equal(bad.detail.includes(GITHUB), false);

	for (let n = 0; n < 6; n += 1) writeFileSync(join(dir, `leak${n}.txt`), SONAR);
	assert.ok(checkNoSecrets("night-files", dir, []).detail.endsWith("leak2.txt, leak3.txt and 2 more"));
	rmSync(root, { recursive: true, force: true });
	delete process.env.NIGHT_TEST_TOKEN;
});
