/**
 * The Tirion flags that hold the Fixer to its rules (src/fixer-flags.ts).
 *   - the hook's own command is run here the way Tirion runs it: it stops a commit, a push and a package install
 *   - the four flags carry every rule and every denied tool; NIGHT_FIXER_STRICT=off leaves them out
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { FIXER_DENIED_TOOLS, FIXER_RULES, FIXER_STOP_MESSAGE, fixerFlags, fixerHooks, fixerRulesText, fixerStrict } = await import("../dist/fixer-flags.js");

/** Run the hook's command as Tirion does: the tool call is in the file that TIRION_HOOK_PAYLOAD_FILE names. */
function hookSays(shellCommand: string) {
	const dir = mkdtempSync(join(tmpdir(), "nighttrace-hook-"));
	try {
		const payload = join(dir, "payload.json");
		writeFileSync(payload, JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: shellCommand } }));
		const hook = JSON.parse(fixerHooks()).hooks.PreToolUse[0].hooks[0];
		const ran = spawnSync("sh", ["-c", hook.command], { env: { PATH: process.env.PATH ?? "", TIRION_HOOK_PAYLOAD_FILE: payload }, encoding: "utf8" });
		return { exit: ran.status, stderr: ran.stderr.trim() };
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

test("fixer flags: the hook stops a commit, a push and a package install", () => {
	for (const stopped of ["git commit -am fix", "git add . && git  commit -m x", "git push origin master", "npm install", "npm install --save-dev c8@12", "npm ci", "npm publish"]) {
		assert.deepEqual(hookSays(stopped), { exit: 2, stderr: FIXER_STOP_MESSAGE }, stopped);
	}
});

test("fixer flags: the hook lets the Fixer's normal commands through", () => {
	for (const allowed of ["npm test", "git status --short", "git diff", "node --test test/a.test.js", "npm run lint", "cat package.json"]) {
		assert.deepEqual(hookSays(allowed), { exit: 0, stderr: "" }, allowed);
	}
});

test("fixer flags: the hook is asked before shell commands only, and a hook that cannot run stops the command", () => {
	const hooks = JSON.parse(fixerHooks());
	assert.deepEqual(Object.keys(hooks.hooks), ["PreToolUse"]);
	assert.equal(hooks.hooks.PreToolUse.length, 1);
	assert.equal(hooks.hooks.PreToolUse[0].matcher, "Bash");
	assert.equal(hooks.hooks.PreToolUse[0].hooks[0].onFailure, "block");
});

test("fixer flags: the four flags carry every rule and every denied tool", () => {
	const flags = fixerFlags("on");
	const after = (flag: string) => flags[flags.indexOf(flag) + 1];
	assert.equal(after("--extra-instructions"), fixerRulesText());
	assert.equal(FIXER_RULES.length, 4);
	for (const rule of FIXER_RULES) assert.ok(fixerRulesText().includes(`${rule}.`), rule);
	assert.equal(after("--hooks-config"), fixerHooks());
	assert.equal(after("--shell-sandbox"), "required");
	const denied = flags.filter((_: string, i: number) => flags[i - 1] === "--deny-tool");
	assert.deepEqual(denied, FIXER_DENIED_TOOLS);
	for (const name of ["webfetch", "websearch", "mcp__*"]) assert.ok(denied.includes(name), name);
	assert.equal(flags.length, 6 + 2 * FIXER_DENIED_TOOLS.length);
});

test("fixer flags: NIGHT_FIXER_STRICT=off leaves the flags out, anything else keeps them", () => {
	assert.deepEqual(fixerFlags("off"), []);
	assert.deepEqual(fixerFlags(" OFF "), []);
	assert.equal(fixerStrict(undefined), true);
	assert.equal(fixerStrict("on"), true);
	assert.equal(fixerStrict(""), true);
	assert.ok(fixerFlags("on").length > 0);
});
