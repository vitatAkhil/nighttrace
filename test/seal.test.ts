/**
 * The seal on a published night (src/seal.ts).
 *   - the seal has one line per file in the format of sha256sum, sorted, without the seal itself
 *   - verify passes while the files are as sealed
 *   - a changed, a removed and an added file each fail the check, by name
 *   - an empty seal fails
 *   - npm run seal writes the seal, and refuses a night that is not there
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { checkSeal, hasSeal, sealLines, sealNight, SEAL_FILE } = await import("../dist/seal.js");

const NL = String.fromCharCode(10);
const root = mkdtempSync(join(tmpdir(), "nighttrace-seal-"));
const sum = (text: string) => createHash("sha256").update(text).digest("hex");

/** A small night: three files, one of them in a folder. */
function night(name: string): string {
	const dir = join(root, name);
	mkdirSync(join(dir, "jobs"), { recursive: true });
	writeFileSync(join(dir, "journal.jsonl"), "{}" + NL);
	writeFileSync(join(dir, "checkpoint.json"), "{}");
	writeFileSync(join(dir, "jobs", "pkg-debug.json"), JSON.stringify({ id: "pkg-debug" }));
	return dir;
}

test("seal: one line per file in the format of sha256sum, sorted, and verify passes on it", () => {
	const dir = night("night-a");
	assert.equal(hasSeal(dir), false);
	assert.equal(sealNight(dir), 3);
	assert.equal(hasSeal(dir), true);
	const lines = readFileSync(join(dir, SEAL_FILE), "utf8").split(NL);
	assert.deepEqual(lines, [`${sum("{}")}  checkpoint.json`, `${sum(JSON.stringify({ id: "pkg-debug" }))}  jobs/pkg-debug.json`, `${sum("{}" + NL)}  journal.jsonl`, ""]);
	// The seal does not count itself, so sealing twice gives the same seal
	assert.deepEqual(sealLines(dir), lines.slice(0, 3));
	assert.deepEqual(checkSeal("night-a", dir), { night: "night-a", name: "Run files unchanged since the seal", result: "PASS", detail: "3 file(s) match their SHA-256 sums in SHA256SUMS" });
});

test("seal: a changed, a removed and an added file each fail the check, by name", () => {
	const dir = night("night-b");
	sealNight(dir);
	writeFileSync(join(dir, "checkpoint.json"), JSON.stringify({ merged: 99 }));
	let check = checkSeal("night-b", dir);
	assert.equal(check.result, "FAIL");
	assert.equal(check.detail, "1 file(s) differ from SHA256SUMS: checkpoint.json was changed");

	rmSync(join(dir, "journal.jsonl"));
	writeFileSync(join(dir, "jobs", "extra.json"), "{}");
	check = checkSeal("night-b", dir);
	assert.equal(check.detail, "3 file(s) differ from SHA256SUMS: checkpoint.json was changed, journal.jsonl is gone, jobs/extra.json was added");

	for (let i = 0; i < 5; i++) writeFileSync(join(dir, `more-${i}.txt`), "x");
	assert.ok(checkSeal("night-b", dir).detail.endsWith("and 3 more"));

	// Sealed again, the night passes again: the seal is as old as its last commit, which git shows
	sealNight(dir);
	assert.equal(checkSeal("night-b", dir).result, "PASS");
});

test("seal: an empty seal fails", () => {
	const dir = join(root, "night-c");
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, SEAL_FILE), "");
	const check = checkSeal("night-c", dir);
	assert.equal(check.result, "FAIL");
	assert.equal(check.detail, "0 file(s) match their SHA-256 sums in SHA256SUMS");
});

test("seal: npm run seal writes the seal, and refuses a night that is not there", () => {
	night("night-d");
	const run = (name: string) => spawnSync(process.execPath, ["dist/seal.js", name], { encoding: "utf8", env: { ...process.env, NIGHTTRACE_RUNS_DIR: root } });
	const done = run("night-d");
	assert.equal(done.status, 0);
	assert.ok(done.stdout.startsWith("sealed 3 file(s) in "));
	assert.equal(checkSeal("night-d", join(root, "night-d")).result, "PASS");
	for (const bad of ["no-such-night", "../night-d", ""]) {
		const refused = bad === "" ? spawnSync(process.execPath, ["dist/seal.js"], { encoding: "utf8", env: { ...process.env, NIGHTTRACE_RUNS_DIR: root } }) : run(bad);
		assert.equal(refused.status, 1, bad);
		assert.ok(refused.stderr.includes("Usage: npm run seal -- <night>"));
	}
	rmSync(root, { recursive: true, force: true });
});
