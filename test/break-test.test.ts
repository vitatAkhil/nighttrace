/**
 * The break test (src/break-test.ts), on a tiny real project with real git.
 *   - a file the tests load gives PASS, a file no test refers to gives FAIL
 *   - tests that already fail, other packages, a run over the limit and no copy are NOT_RUN, never a pass
 *   - when the merge commit needs other packages, the same change is tested at the checkout's commit, while it is still there
 *   - the fork's own checkout is never changed, and the copy is removed
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { BREAK_LINE, breakTest, broken, codeFilesOf, samePackages, stillThere } = await import("../dist/break-test.js");
const { runCommand } = await import("../dist/run.js");

const NL = String.fromCharCode(10);
const root = mkdtempSync(join(tmpdir(), "nighttrace-break-"));
const repo = join(root, "repo");
const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Sam", "-c", "user.email=sam@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: repo, encoding: "utf8" }).trim();
const file = (name: string, text: string) => { mkdirSync(join(repo, name, ".."), { recursive: true }); writeFileSync(join(repo, name), text); };

/** A project whose test loads lib/reached.js, and has a script no test refers to. */
mkdirSync(repo, { recursive: true });
git("init", "-q");
file("package.json", JSON.stringify({ name: "tiny", scripts: { test: "node test.js" } }));
file("lib/reached.js", "module.exports = (a, b) => a == b;" + NL);
file("scripts/unreached.js", "#!/usr/bin/env node" + NL + "Promise.reject(new Error('on purpose'));" + NL);
file("test.js", "const same = require('./lib/reached.js');" + NL + "if (!same(1, 1)) process.exit(1);" + NL);
git("add", "-A");
git("commit", "-q", "-m", "first");
file("lib/reached.js", "module.exports = (a, b) => a === b;" + NL);
git("commit", "-q", "-am", "reached");
const REACHED = git("rev-parse", "HEAD");
const REACHED_DIFF = git("diff", "-U0", "HEAD^", "HEAD") + NL;
file("scripts/unreached.js", "#!/usr/bin/env node" + NL + "Promise.reject(new Error('on purpose')).catch(() => {});" + NL);
git("commit", "-q", "-am", "unreached");
const UNREACHED = git("rev-parse", "HEAD");
const UNREACHED_DIFF = git("diff", "-U0", "HEAD^", "HEAD") + NL;

const runTests = (cwd: string) => runCommand(process.execPath, ["test.js"], { cwd, timeout: 60_000 });
const deps = (name: string, more: object = {}) => ({ target: repo, tree: join(root, name), git: "git", runTests, ...more });

test("break test: the code files of a change, and where the line that throws goes", () => {
	assert.deepEqual(codeFilesOf(REACHED_DIFF), ["lib/reached.js"]);
	const many = ["a.js", "b.ts", "c.mjs", "d.cjs", "e.tsx", "README.md", "package.json"].map((name) => [`diff --git a/${name} b/${name}`, `--- a/${name}`, `+++ b/${name}`, "@@ -1 +1 @@", "-a", "+b"].join(NL)).join(NL);
	assert.deepEqual(codeFilesOf(many), ["a.js", "b.ts", "c.mjs"]);
	assert.deepEqual(codeFilesOf(["diff --git a/gone.js b/gone.js", "--- a/gone.js", "+++ /dev/null", "@@ -1 +0,0 @@", "-a"].join(NL)), []);
	assert.equal(broken("a();" + NL), BREAK_LINE + NL + "a();" + NL);
	assert.equal(broken("#!/usr/bin/env node" + NL + "a();" + NL), "#!/usr/bin/env node" + NL + BREAK_LINE + NL + "a();" + NL);
	assert.equal(broken("#!/usr/bin/env node"), "#!/usr/bin/env node" + NL + BREAK_LINE + NL);
});

test("break test: a file the tests load gives PASS, a file no test refers to gives FAIL", async () => {
	assert.deepEqual(await breakTest("sonar-K1", REACHED, REACHED_DIFF, deps("t1")), { state: "PASS", detail: "the tests fail when lib/reached.js is broken, so they load it" });
	assert.deepEqual(await breakTest("sonar-K2", UNREACHED, UNREACHED_DIFF, deps("t2")), { state: "FAIL", detail: "the tests still pass with scripts/unreached.js broken: no test reaches it" });
	// The copies are gone, and the checkout is as it was
	assert.equal(existsSync(join(root, "t1")) || existsSync(join(root, "t2")), false);
	assert.equal(git("status", "--short"), "");
	assert.equal(readFileSync(join(repo, "lib/reached.js"), "utf8").includes(BREAK_LINE), false);
	assert.equal(git("worktree", "list").split(NL).length, 1);
});

test("break test: what cannot be run is NOT_RUN or NOT_APPLICABLE, never a pass", async () => {
	assert.deepEqual(await breakTest("pkg-async", REACHED, REACHED_DIFF, deps("t3")), { state: "NOT_APPLICABLE", detail: "the merge changed no code file" });
	assert.equal((await breakTest("sonar-K1", REACHED, "", deps("t3"))).state, "NOT_APPLICABLE");
	assert.deepEqual(await breakTest("sonar-K1", "0".repeat(40), REACHED_DIFF, deps("t3")), { state: "NOT_RUN", detail: "no copy of the repository could be made at the merge commit" });
	const failing = (cwd: string) => runCommand(process.execPath, ["-e", "process.exit(1)"], { cwd, timeout: 60_000 });
	assert.deepEqual(await breakTest("sonar-K1", REACHED, REACHED_DIFF, deps("t4", { runTests: failing })), { state: "NOT_RUN", detail: "the tests already fail at the merge commit, before anything is broken" });
	// A clock that jumps past the limit: the first run is too slow, then only the run with the broken file
	let ticks = 0;
	assert.deepEqual(await breakTest("sonar-K1", REACHED, REACHED_DIFF, deps("t5", { limitMs: 10, clock: () => ticks++ * 10 })), { state: "NOT_RUN", detail: "the tests ran over the time limit" });
	const times = [0, 1, 2, 50];
	assert.deepEqual(await breakTest("sonar-K1", REACHED, REACHED_DIFF, deps("t6", { limitMs: 10, clock: () => times.shift() ?? 0 })), { state: "NOT_RUN", detail: "the tests ran over the time limit with lib/reached.js broken" });
	assert.equal(git("worktree", "list").split(NL).length, 1);
});

test("break test: the copy uses the checkout's packages only when they are the same", async () => {
	mkdirSync(join(repo, "node_modules", "left"), { recursive: true });
	writeFileSync(join(repo, "node_modules", "left", "index.js"), "module.exports = 1;" + NL);
	const sees = (cwd: string) => runCommand(process.execPath, ["-e", "require('left'); require('./test.js')"], { cwd, timeout: 60_000 });
	assert.equal((await breakTest("sonar-K1", REACHED, REACHED_DIFF, deps("t7", { runTests: sees }))).state, "PASS");
	assert.equal(samePackages(repo, repo), true);
	// The checkout has moved on to other packages than the merge commit had
	file("package.json", JSON.stringify({ name: "tiny", scripts: { test: "node test.js" }, dependencies: { left: "1.0.0" } }));
	assert.deepEqual(await breakTest("sonar-K1", REACHED, REACHED_DIFF, deps("t8", { runTests: sees })), { state: "NOT_RUN", detail: "the merge commit needs other packages than the checkout has" });
	// Once that is the checkout's own commit, the same change is tested there
	git("commit", "-q", "-am", "packages");
	assert.deepEqual(await breakTest("sonar-K1", REACHED, REACHED_DIFF, deps("t9", { runTests: sees })), { state: "PASS", detail: "the tests fail when lib/reached.js is broken, so they load it (tested at the checkout's commit, which still has the change)" });
	assert.deepEqual(await breakTest("sonar-K2", UNREACHED, UNREACHED_DIFF, deps("t10", { runTests: sees })), { state: "FAIL", detail: "the tests still pass with scripts/unreached.js broken: no test reaches it (tested at the checkout's commit, which still has the change)" });
	assert.equal(stillThere(REACHED_DIFF, repo), true);
	// But not when the change itself is gone from the code
	file("lib/reached.js", "module.exports = (a, b) => Object.is(a, b);" + NL);
	git("commit", "-q", "-am", "rewritten");
	assert.equal(stillThere(REACHED_DIFF, repo), false);
	assert.deepEqual(await breakTest("sonar-K1", REACHED, REACHED_DIFF, deps("t11", { runTests: sees })), { state: "NOT_RUN", detail: "the merge commit needs other packages than the checkout has, and the change is no longer in the checkout's code" });
	writeFileSync(join(repo, "package-lock.json"), "{}");
	assert.equal(samePackages(repo, join(root, "nowhere")), false);
	assert.equal(git("worktree", "list").split(NL).length, 1);
	rmSync(root, { recursive: true, force: true });
});
