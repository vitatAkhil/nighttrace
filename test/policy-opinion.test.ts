/**
 * A second opinion on every changed file, from Tirion's permission policy (src/policy-opinion.ts).
 *   - a fix whose files Tirion allows has no hold, and the record says so
 *   - a file Tirion would ask a person about is a hold: the job is not merged by NightTrace
 *   - in a package update, package.json and its lock file are expected and are not a hold
 *   - no Tirion, no git, a failed diff, no changed file and the setting off give no hold; an answer that cannot be read is counted
 *   - verify counts the records and names one that cannot be read or whose hold was changed
 *   - with a real Tirion: a workflow file is "Ask", a source file is "Allow"
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "nighttrace-policy-"));
process.env.NIGHTTRACE_RUNS_DIR = join(root, "log");
delete process.env.NIGHT_POLICY_OPINION;
const { MAX_FILES, POLICY_DIR, askPolicy, checkPolicy, holdReason, policyArgs, policyHold, policyOn, readOpinion, readPolicy } = await import("../dist/policy-opinion.js");
const { findTirion } = await import("../dist/tools.js");

const TAB = String.fromCharCode(9);
const LINE_BREAK = String.fromCharCode(10);
const log = () => readFileSync(join(root, "log", "night-shift.log"), "utf8");
const RUNS_LATER = "writes a file that runs code later or grants permissions";
const answer = (decision: string, reason: string) => JSON.stringify({ schema: 1, command: "permissions.check", data: { operation: "edit", decision, reason } });

/** A runner that plays git and Tirion: git lists these files as changed, Tirion asks about the files in "asked". */
function fakeRun(changed: string[], asked: Record<string, string> = {}, calls: string[][] = [], diffExit = 0) {
	return async (prog: string, args: string[]) => {
		calls.push([prog, ...args]);
		if (prog === "/bin/git") return { exitCode: diffExit, stdout: changed.map((path) => ["M", path].join(TAB)).join(LINE_BREAK) + LINE_BREAK, stderr: "" };
		const path = args[args.indexOf("--target") + 1];
		if (asked[path] === "unreadable") return { exitCode: 1, stdout: "this is not JSON", stderr: "" };
		return { exitCode: 0, stdout: asked[path] ? answer("Ask", asked[path]) : answer("Allow", "Editing files is allowed by default"), stderr: "" };
	};
}

test("policy opinion: a fix whose files Tirion allows has no hold, and the record says so", async () => {
	const dir = join(root, "night-allow");
	const calls: string[][] = [];
	assert.equal(await policyHold(dir, "sonar-1", "sonar", "/tmp/target", fakeRun(["lib/a.js", "test/a.test.js"], {}, calls), "/bin/tirion", "/bin/git"), undefined);
	assert.deepEqual(calls, [
		["/bin/git", "diff", "master...HEAD", "--name-status"],
		["/bin/tirion", "permissions", "check", "edit", "--target", "lib/a.js", "--json"],
		["/bin/tirion", "permissions", "check", "edit", "--target", "test/a.test.js", "--json"],
	]);
	assert.deepEqual(policyArgs("lib/a.js"), ["permissions", "check", "edit", "--target", "lib/a.js", "--json"]);
	assert.deepEqual(JSON.parse(readFileSync(join(dir, POLICY_DIR, "sonar-1.json"), "utf8")), { files: 2, allowed: 2, notAnswered: 0, asks: [] });
	assert.ok(log().includes("Checker, sonar-1: Tirion's permission policy on 2 changed file(s): 2 allowed, 0 it would ask a person about (0 expected in a package update), 0 not answered"));
	assert.equal(policyOn(undefined), true);
	assert.equal(policyOn(" OFF "), false);
});

test("policy opinion: a file Tirion would ask a person about is a hold", async () => {
	const dir = join(root, "night-ask");
	const asked = { ".husky/pre-commit": RUNS_LATER, "package.json": RUNS_LATER };
	const hold = await policyHold(dir, "sonar-2", "sonar", "/tmp/target", fakeRun(["lib/a.js", ".husky/pre-commit", "package.json"], asked), "/bin/tirion", "/bin/git");
	assert.equal(hold, `Tirion's permission policy would ask a person before a change to .husky/pre-commit and 1 more (${RUNS_LATER})`);
	const record = readPolicy(dir)[0].record;
	assert.deepEqual([record.files, record.allowed, record.notAnswered, record.hold], [3, 1, 0, hold]);
	assert.deepEqual(record.asks.map((ask: { path: string; expected: boolean }) => [ask.path, ask.expected]), [[".husky/pre-commit", false], ["package.json", false]]);
	assert.ok(log().includes(`Checker, sonar-2: not merged by NightTrace: ${hold}`));
	assert.equal(holdReason([{ path: "a.yml", decision: "Deny", reason: "", expected: false }]), "Tirion's permission policy would ask a person before a change to a.yml (Deny)");
});

test("policy opinion: in a package update, package.json and its lock file are expected and are not a hold", async () => {
	const dir = join(root, "night-update");
	const asked = { "package.json": RUNS_LATER, "package-lock.json": RUNS_LATER };
	assert.equal(await policyHold(dir, "pkg-debug", "package-update", "/tmp/target", fakeRun(["package.json", "package-lock.json"], asked), "/bin/tirion", "/bin/git"), undefined);
	const record = readPolicy(dir)[0].record;
	assert.deepEqual(record.asks.map((ask: { path: string; expected: boolean }) => [ask.path, ask.expected]), [["package.json", true], ["package-lock.json", true]]);
	assert.equal(record.hold, undefined);
	assert.ok(log().includes("pkg-debug: Tirion's permission policy on 2 changed file(s): 0 allowed, 2 it would ask a person about (2 expected in a package update), 0 not answered"));

	// Another file of the same update is still a hold
	const hold = await policyHold(dir, "pkg-other", "package-update", "/tmp/target", fakeRun(["package.json", ".npmrc"], { ...asked, ".npmrc": "matched a deny rule" }), "/bin/tirion", "/bin/git");
	assert.equal(hold, "Tirion's permission policy would ask a person before a change to .npmrc (matched a deny rule)");
});

test("policy opinion: no Tirion, no git, a failed diff, no changed file and the setting off give no hold", async () => {
	const dir = join(root, "night-none");
	const asked = { "ci.yml": RUNS_LATER };
	const calls: string[][] = [];
	assert.equal(await policyHold(dir, "job-a", "sonar", "/tmp/target", fakeRun(["ci.yml"], asked, calls), "", "/bin/git"), undefined);
	assert.equal(await policyHold(dir, "job-a", "sonar", "/tmp/target", fakeRun(["ci.yml"], asked, calls), "/bin/tirion", ""), undefined);
	process.env.NIGHT_POLICY_OPINION = "off";
	try {
		assert.equal(await policyHold(dir, "job-a", "sonar", "/tmp/target", fakeRun(["ci.yml"], asked, calls), "/bin/tirion", "/bin/git"), undefined);
	} finally {
		delete process.env.NIGHT_POLICY_OPINION;
	}
	assert.deepEqual(calls, []);
	assert.equal(await policyHold(dir, "job-a", "sonar", "/tmp/target", fakeRun(["ci.yml"], asked, calls, 128), "/bin/tirion", "/bin/git"), undefined);
	assert.equal(await policyHold(dir, "job-a", "sonar", "/tmp/target", fakeRun([], asked, calls), "/bin/tirion", "/bin/git"), undefined);
	assert.equal(existsSync(join(dir, POLICY_DIR)), false);

	// An answer that cannot be read is counted and is not a hold; more files than the limit are counted too
	assert.equal(await policyHold(dir, "job-b", "sonar", "/tmp/target", fakeRun(["lib/a.js", "lib/b.js"], { "lib/b.js": "unreadable" }), "/bin/tirion", "/bin/git"), undefined);
	assert.deepEqual([readPolicy(dir)[0].record.allowed, readPolicy(dir)[0].record.notAnswered], [1, 1]);
	const many = Array.from({ length: MAX_FILES + 5 }, (unused, index) => `lib/file${index}.js`);
	const record = await askPolicy("/tmp/target", many, "sonar", fakeRun([]), "/bin/tirion");
	assert.deepEqual([record.files, record.allowed, record.notAnswered], [MAX_FILES + 5, MAX_FILES, 5]);
	for (const stdout of ["no JSON", JSON.stringify({ data: {} }), JSON.stringify({ data: { decision: "" } })]) assert.equal(readOpinion(stdout), undefined);
	assert.deepEqual(readOpinion(JSON.stringify({ data: { decision: "Ask" } })), { decision: "Ask", reason: "" });
});

test("policy opinion: verify counts the records and names one that cannot be read or whose hold was changed", async () => {
	const dir = join(root, "night-verify");
	await policyHold(dir, "job-1", "sonar", "/tmp/target", fakeRun(["lib/a.js"]), "/bin/tirion", "/bin/git");
	await policyHold(dir, "job-2", "sonar", "/tmp/target", fakeRun(["lib/a.js", "ci.yml"], { "ci.yml": RUNS_LATER }), "/bin/tirion", "/bin/git");
	const good = checkPolicy("night-verify", dir);
	assert.deepEqual([good.name, good.result, good.detail], ["Tirion policy", "PASS", "2 job(s): Tirion's policy was asked about 3 changed file(s), would ask a person about 1, and 1 job(s) were left for a person"]);
	assert.deepEqual(readPolicy(join(root, "no-night")), []);

	// Someone takes the hold out of a record: verify sees that the answers still give one
	const file = join(dir, POLICY_DIR, "job-2.json");
	const record = JSON.parse(readFileSync(file, "utf8"));
	delete record.hold;
	writeFileSync(file, JSON.stringify(record));
	mkdirSync(join(dir, POLICY_DIR), { recursive: true });
	writeFileSync(join(dir, POLICY_DIR, "job-3.json"), "this is not JSON");
	const bad = checkPolicy("night-verify", dir);
	assert.equal(bad.result, "FAIL");
	assert.ok(bad.detail.includes("job-2: the hold is not the one its answers give; job-3: the record cannot be read"));
});

test("policy opinion: a real Tirion would ask a person about a workflow file and allows a source file", { skip: !findTirion() }, async () => {
	const record = await askPolicy(root, [".github/workflows/ci.yml", "lib/index.js"], "sonar", (await import("../dist/run.js")).runCommand, findTirion());
	assert.deepEqual([record.files, record.allowed, record.notAnswered], [2, 1, 0]);
	assert.deepEqual(record.asks.map((ask: { path: string; decision: string }) => [ask.path, ask.decision]), [[".github/workflows/ci.yml", "Ask"]]);
	assert.ok(record.hold.startsWith("Tirion's permission policy would ask a person before a change to .github/workflows/ci.yml"));
	rmSync(root, { recursive: true, force: true });
});
