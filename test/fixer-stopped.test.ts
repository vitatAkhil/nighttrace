/**
 * The Fixer's hook stops commits, pushes and installs. A review found that short and long forms got past it:
 * "npm i", "npm add", "npm --prefix . install", "yarn add", "git -C . commit".
 * These tests run the real pattern through grep -E, the way the hook does, on a tool call as Tirion writes it.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { FIXER_STOPPED } from "../dist/fixer-flags.js";

function stopped(command: string): boolean {
	try {
		execFileSync("grep", ["-Eq", FIXER_STOPPED], { input: JSON.stringify({ tool_name: "Bash", tool_input: { command } }) });
		return true;
	} catch {
		return false;
	}
}

test("installs, commits and pushes are stopped in their short and long forms", () => {
	const commands = [
		"npm install left-pad", "npm i left-pad", "npm i", "npm ci", "npm add left-pad", "npm publish",
		"npm --prefix . install left-pad", "pnpm add left-pad", "yarn add left-pad", "yarn install",
		"git commit -m x", "git push origin HEAD", "git -C . commit -m x", "cd lib && git push",
	];
	for (const command of commands) assert.equal(stopped(command), true, command);
});

test("the commands a fix needs are not stopped", () => {
	const commands = [
		"npm test", "npm run build", "npm run test:ci", "npm run lint", "npm info left-pad", "npm ls",
		"npx mocha test/install.test.js", "git status", "git diff", "git log --oneline -5", "yarn test",
	];
	for (const command of commands) assert.equal(stopped(command), false, command);
});

test("the pattern is safe inside the hook's double quotes", () => {
	for (const sign of ['"', "$", "`", String.fromCharCode(92)]) assert.ok(!FIXER_STOPPED.includes(sign), sign);
});