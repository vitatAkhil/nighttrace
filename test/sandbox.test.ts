/**
 * Limit 5: a target's code (npm install, npm test, and Tirion, which runs npm test itself) runs as the same
 * user as NightTrace. These tests check what that code can see: only repoEnv's or agentEnv's settings,
 * and, inside bubblewrap, empty login folders and files. Limit 4: the guard's scripts check.
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { agentEnv, findBwrap, repoEnv, repoSandbox, rootArgs, runCommand, runRepoCommand } from "../dist/run.js";
import { scriptsChanged } from "../dist/agents/jobs.js";

/** A home folder with an SSH key, a GitHub login, an npm login, and NightTrace's .env beside it. */
function fakeHome(): { home: string; envFile: string } {
	const home = mkdtempSync(join(tmpdir(), "nighttrace-sandbox-"));
	mkdirSync(join(home, ".ssh"));
	writeFileSync(join(home, ".ssh/id_test"), "ssh key");
	mkdirSync(join(home, ".config/gh"), { recursive: true });
	writeFileSync(join(home, ".config/gh/hosts.yml"), "github.com: token");
	writeFileSync(join(home, ".npmrc"), "//registry.npmjs.org/:_authToken=npm token");
	const envFile = join(home, "nighttrace.env");
	writeFileSync(envFile, "SLACK_WEBHOOK_URL=slack token");
	return { home, envFile };
}

test("repoSandbox: without bubblewrap the command runs as it is", () => {
	assert.deepEqual(repoSandbox("npm", ["test"], { bwrap: "", home: "/home/sam", ownEnvFile: "/x/.env" }), { prog: "npm", args: ["test"] });
});

test("repoSandbox: hides the login folders and files that exist, and nothing else", () => {
	const { home, envFile } = fakeHome();
	try {
		const hide = [
			"--tmpfs", `${home}/.config/gh`, "--tmpfs", `${home}/.ssh`,
			"--ro-bind", "/dev/null", `${home}/.npmrc`, "--ro-bind", "/dev/null", envFile,
		];
		const npm = repoSandbox("npm", ["test"], { bwrap: "/usr/bin/bwrap", home, ownEnvFile: envFile, dieWithParent: true });
		assert.equal(npm.prog, "/usr/bin/bwrap");
		assert.deepEqual(npm.args, [...rootArgs(home), ...hide, "--die-with-parent", "--new-session", "--", "npm", "test"]);
		// Tirion is not tied to the night process: the night's own stop handling stops it (leftovers.ts)
		const tirion = repoSandbox("tirion", ["--prompt", "x"], { bwrap: "/usr/bin/bwrap", home, ownEnvFile: envFile });
		assert.deepEqual(tirion.args, [...rootArgs(home), ...hide, "--new-session", "--", "tirion", "--prompt", "x"]);
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});

test("rootArgs: every top-level entry comes back, and the folder that holds home shows home only", () => {
	const root = mkdtempSync(join(tmpdir(), "nighttrace-root-"));
	try {
		mkdirSync(join(root, "usr"));
		mkdirSync(join(root, "home/sam"), { recursive: true });
		mkdirSync(join(root, "home/other"));
		writeFileSync(join(root, "init"), "");
		symlinkSync("usr/bin", join(root, "bin"));
		const args = rootArgs("/home/sam", root);
		const triples = new Set([0, 3, 6, 9].map((i) => args.slice(i, i + 3).join(" ")));
		assert.equal(args.length, 14);
		for (const t of ["--dev-bind /usr /usr", "--ro-bind /init /init", "--symlink usr/bin /bin"]) assert.ok(triples.has(t), `${t} in ${args.join(" ")}`);
		assert.deepEqual(args.slice(-5), ["--dir", "/home", "--bind", "/home/sam", "/home/sam"]);
		assert.ok(!args.includes("/home/other"));
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("findBwrap: off when asked, when missing, and when it cannot start a command", () => {
	assert.equal(findBwrap({ NIGHTTRACE_SANDBOX: "off", BWRAP_BIN: "/bin/sh" }), undefined);
	assert.equal(findBwrap({ BWRAP_BIN: "/no/such/bwrap" }), undefined);
	// A bubblewrap that cannot start a command (as where user namespaces are forbidden): /bin/false always fails
	assert.equal(findBwrap({ BWRAP_BIN: "/bin/false" }), undefined);
});

test("agentEnv and repoEnv: NightTrace's keys never reach a target's code or Tirion", () => {
	const env = {
		PATH: "/bin", HOME: "/home/sam", OLLAMA_HOST: "127.0.0.1:11434", NIGHTTRACE_RUNS: "/runs",
		SLACK_WEBHOOK_URL: "s", GMAIL_APP_PASSWORD: "g", SONAR_TOKEN: "t", GITHUB_TOKEN: "h",
	};
	assert.deepEqual(agentEnv(env), { PATH: "/bin", HOME: "/home/sam", NIGHTTRACE_RUNS: "/runs", OLLAMA_HOST: "127.0.0.1:11434" });
	assert.deepEqual(repoEnv(env), { PATH: "/bin", HOME: "/home/sam", NIGHTTRACE_RUNS: "/runs" });
});

test("runRepoCommand: the target's command does not see NightTrace's keys", async () => {
	const saved = process.env.SONAR_TOKEN;
	process.env.SONAR_TOKEN = "sonar token";
	try {
		const result = await runRepoCommand("sh", ["-c", "printenv SONAR_TOKEN || echo none"], { cwd: tmpdir() });
		assert.equal(result.stdout.trim(), "none");
	} finally {
		if (saved === undefined) delete process.env.SONAR_TOKEN;
		else process.env.SONAR_TOKEN = saved;
	}
});

test("repoSandbox in bubblewrap: the login folders are empty and the login files are blank", { skip: findBwrap() === undefined && "bubblewrap is not available here" }, async () => {
	const { home, envFile } = fakeHome();
	try {
		const files = [`${home}/.ssh/id_test`, `${home}/.config/gh/hosts.yml`, `${home}/.npmrc`, envFile];
		const run = repoSandbox("sh", ["-c", `ls -A ${home}/.ssh ${home}/.config/gh; cat ${files.join(" ")} 2>/dev/null; echo done`], { home, ownEnvFile: envFile });
		const result = await runCommand(run.prog, run.args, { cwd: home });
		assert.equal(result.exitCode, 0, result.stderr);
		assert.ok(!result.stdout.includes("token") && !result.stdout.includes("ssh key"), result.stdout);
		assert.ok(result.stdout.trim().endsWith("done"), result.stdout);
		// Outside the sandbox nothing changed
		assert.equal(readFileSync(`${home}/.config/gh/hosts.yml`, "utf8"), "github.com: token");
		assert.ok(existsSync(`${home}/.ssh/id_test`));
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});

test("scriptsChanged: compares the scripts themselves, wherever they are in the file", () => {
	const before = JSON.stringify({ name: "a", scripts: { test: "node --test", prepare: "echo hi" }, dependencies: { x: "1.0.0" } }, null, 2);
	assert.equal(scriptsChanged(before, before.replace("1.0.0", "1.0.1")), false);
	assert.equal(scriptsChanged(before, before.replace("echo hi", "node steal.js")), true);
	assert.equal(scriptsChanged(JSON.stringify({ name: "a" }), JSON.stringify({ name: "a", scripts: { postinstall: "x" } })), true);
	assert.equal(scriptsChanged(JSON.stringify({ name: "a" }), JSON.stringify({ name: "b" })), false);
	assert.equal(scriptsChanged(before, "{ not json"), true);
});
