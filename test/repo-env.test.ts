/**
 * Programs that run a target repository's code get a clean environment:
 *   - repoEnv keeps only the basic settings (PATH, HOME, ...) and drops everything else
 *   - a program started with repoEnv cannot see NightTrace's own keys from .env
 *   - every npm call in the Scout, the Fixer, the Checker and the Reviewer passes repoEnv()
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";

const { REPO_ENV_KEYS, repoEnv, runCommand } = await import("../dist/run.js");

const fakeKey = ["not", "a", "real", "key"].join("-");
const keyNames = ["GMAIL_APP_PASSWORD", "SLACK_WEBHOOK_URL", "DISCORD_WEBHOOK_URL", "SONAR_TOKEN", "GH_TOKEN", "MAIL_TO"];

function envWithKeys(): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: "/home/sam", LANG: "C.UTF-8" };
	for (const name of keyNames) env[name] = fakeKey;
	return env;
}

test("repoEnv keeps the basic settings and drops NightTrace's keys", () => {
	const clean = repoEnv(envWithKeys());
	assert.equal(clean.PATH, process.env.PATH);
	assert.equal(clean.HOME, "/home/sam");
	assert.equal(clean.LANG, "C.UTF-8");
	for (const name of keyNames) assert.equal(clean[name], undefined, `${name} must not be passed on`);
	for (const key of Object.keys(clean)) assert.ok(REPO_ENV_KEYS.includes(key), `${key} is not on the list`);
});

test("a program started with repoEnv cannot see NightTrace's keys", async () => {
	const result = await runCommand("/bin/sh", ["-c", "env"], { env: repoEnv(envWithKeys()) });
	assert.equal(result.exitCode, 0);
	assert.ok(result.stdout.includes("HOME=/home/sam"));
	assert.ok(!result.stdout.includes(fakeKey), "a key reached the program");
});

test("every npm call that runs a target repository passes repoEnv()", () => {
	const starts = ["runCommand(npmPath", 'runCommand("npm"', "runCommand(resolvedProg"];
	let calls = 0;
	for (const file of ["src/agents/jobs.ts", "src/agents/scout.ts", "src/agents/reviewer.ts"]) {
		const text = readFileSync(file, "utf8");
		for (const start of starts) {
			let at = text.indexOf(start);
			while (at !== -1) {
				const call = text.slice(at, text.indexOf("});", at) + 3);
				assert.ok(call.includes("env: repoEnv()"), `${file}: ${call.split("\n")[0]} does not pass repoEnv()`);
				calls++;
				at = text.indexOf(start, at + 1);
			}
		}
	}
	assert.equal(calls, 8);
});