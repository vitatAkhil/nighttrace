/**
 * Tirion's secrets scan as a guard of the job's guard step (src/secret-scan.ts).
 *   - only the files a fix added or changed are scanned, and a deleted file is left out
 *   - a finding becomes the guard's reason, with the place and never the value
 *   - a clean scan, an answer that cannot be read, no Tirion and NIGHT_SECRET_SCAN=off let the job go on
 *   - with a real Tirion: a file with a token-shaped text is found, a clean file is not
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { changedPaths, scanArgs, scanFindings, secretFinding, secretScanOn } = await import("../dist/secret-scan.js");
const { findTirion } = await import("../dist/tools.js");

const TAB = String.fromCharCode(9);
const LINE_BREAK = String.fromCharCode(10);
const status = (...rows: string[][]) => rows.map((row) => row.join(TAB)).join(LINE_BREAK);
const answer = (outcome: string, findings: object[]) => JSON.stringify({ schema: 1, command: "secrets.scan", data: { outcome, complete: true, findings } });

/** A runner that answers like Tirion and keeps what it was asked. */
function fakeRun(stdout: string, calls: { prog: string; args: string[]; cwd: string }[] = []) {
	return async (prog: string, args: string[], opts: { cwd: string; timeout: number }) => {
		calls.push({ prog, args, cwd: opts.cwd });
		return { exitCode: stdout.includes("findings") ? 1 : 0, stdout, stderr: "" };
	};
}

test("secret scan: only the files a fix added or changed are scanned", () => {
	const diff = status(["M", "lib/a.js"], ["A", "test/b.test.js"], ["D", "lib/gone.js"], ["R100", "lib/old.js", "lib/new.js"]) + LINE_BREAK;
	assert.deepEqual(changedPaths(diff), ["lib/a.js", "test/b.test.js", "lib/new.js"]);
	assert.deepEqual(changedPaths(""), []);
	assert.deepEqual(scanArgs(["lib/a.js", "lib/new.js"]), ["secrets", "scan", ".", "--json", "--no-progress", "--include", "lib/a.js", "--include", "lib/new.js"]);
	assert.equal(secretScanOn(undefined), true);
	assert.equal(secretScanOn(" OFF "), false);
});

test("secret scan: a finding becomes the guard's reason, with the place and never the value", async () => {
	const calls: { prog: string; args: string[]; cwd: string }[] = [];
	const found = answer("findings", [{ path: "lib/a.js", line: 4 }, { path: "lib/a.js", line: 9 }, { path: "lib/c.js", line: 1 }, { path: "lib/d.js", line: 2 }]);
	const reason = await secretFinding("/repo", status(["M", "lib/a.js"], ["A", "lib/c.js"]), fakeRun(found, calls), "/bin/tirion");
	assert.equal(reason, "guard: Tirion's secrets scan found what looks like a secret in lib/a.js line 4, lib/a.js line 9, lib/c.js line 1");
	assert.deepEqual(calls, [{ prog: "/bin/tirion", args: scanArgs(["lib/a.js", "lib/c.js"]), cwd: "/repo" }]);
	assert.deepEqual(scanFindings(answer("findings", [{}])), ["a file line ?"]);
});

test("secret scan: a clean scan, an unreadable answer, no Tirion and the switch set to off let the job go on", async () => {
	const diff = status(["M", "lib/a.js"]);
	assert.equal(await secretFinding("/repo", diff, fakeRun(answer("clean", [])), "/bin/tirion"), undefined);
	assert.equal(await secretFinding("/repo", diff, fakeRun("this is not JSON"), "/bin/tirion"), undefined);
	const calls: { prog: string; args: string[]; cwd: string }[] = [];
	const found = answer("findings", [{ path: "lib/a.js", line: 4 }]);
	assert.equal(await secretFinding("/repo", diff, fakeRun(found, calls), ""), undefined);
	assert.equal(await secretFinding("/repo", status(["D", "lib/a.js"]), fakeRun(found, calls), "/bin/tirion"), undefined);
	process.env.NIGHT_SECRET_SCAN = "off";
	try {
		assert.equal(await secretFinding("/repo", diff, fakeRun(found, calls), "/bin/tirion"), undefined);
	} finally {
		delete process.env.NIGHT_SECRET_SCAN;
	}
	assert.deepEqual(calls, []);
});

test("secret scan: a real Tirion finds a token-shaped text in a changed file and nothing in a clean one", { skip: !findTirion() }, async () => {
	const repo = mkdtempSync(join(tmpdir(), "nighttrace-secret-"));
	try {
		mkdirSync(join(repo, "lib"));
		// Made up here, at run time, from two parts: this file itself holds nothing that looks like a secret.
		const made = ["gh", "p_"].join("") + Array.from({ length: 36 }, (_, i) => "aB3dE5gH7jK9mN1pQ2rS4tU6vW8xY0zC"[(i * 7) % 32]).join("");
		writeFileSync(join(repo, "lib", "leak.js"), `const token = "${made}";` + LINE_BREAK);
		writeFileSync(join(repo, "lib", "fine.js"), "const answer = 42;" + LINE_BREAK);
		execFileSync("git", ["init", "-q"], { cwd: repo });
		execFileSync("git", ["add", "-A"], { cwd: repo });

		const reason = await secretFinding(repo, status(["A", "lib/leak.js"], ["A", "lib/fine.js"]));
		assert.equal(reason, "guard: Tirion's secrets scan found what looks like a secret in lib/leak.js line 1");
		assert.equal(reason?.includes(made), false);
		assert.equal(await secretFinding(repo, status(["A", "lib/fine.js"])), undefined);
	} finally {
		rmSync(repo, { recursive: true, force: true });
	}
});
