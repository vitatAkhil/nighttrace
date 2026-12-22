/**
 * Which version a package update takes (src/version-fit.ts).
 *   - the newest version that fits: its Node range, the packages it needs beside it, and its age
 *   - night 5's three give-ups: two now get a version that fits, and the third gets no job instead of a failed install
 *   - a release younger than the wait is passed over; NIGHT_RELEASE_AGE_DAYS=0 turns the wait off
 *   - pre-releases and versions above the newest release are never taken
 *   - a registry that does not answer keeps the newest version, and the answer for a package is asked once a night
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "nighttrace-version-fit-"));
process.env.NIGHTTRACE_RUNS_DIR = join(root, "log");
delete process.env.NIGHT_RELEASE_AGE_DAYS;
const { compareVersions, fitVersion, majorAccepted, pickVersion, readCandidates, releaseAgeDays, versionNumbers, whyNot } = await import("../dist/version-fit.js");

const log = () => readFileSync(join(root, "log", "night-shift.log"), "utf8");
const NOW = Date.parse("2026-12-22T00:00:00Z");
const daysAgo = (days: number) => new Date(NOW - days * 86400000).toISOString();
/** The winston fork of night 5: Node 12 and up, @babel/core 7. */
const winston = { node: ">= 12.0.0", installed: (name: string) => (name === "@babel/core" ? "7.29.21" : undefined) };

/** A registry: npm view answers from these versions. It keeps what it was asked. */
function registry(versions: { version: string; node?: string; peers?: Record<string, string>; days?: number }[], calls: string[][] = []) {
	return async (args: string[]) => {
		calls.push(args);
		if (args[1] === "time") return JSON.stringify(Object.fromEntries(versions.map((entry) => [entry.version, daysAgo(entry.days ?? 400)])));
		const list = versions.map((entry) => ({ version: entry.version, engines: entry.node ? { node: entry.node } : undefined, peerDependencies: entry.peers }));
		return JSON.stringify(list.length === 1 ? list[0] : list);
	};
}

test("version fit: versions are compared by their numbers, and a pre-release is not a plain version", () => {
	assert.deepEqual(versionNumbers("7.29.7"), [7, 29, 7]);
	for (const version of ["8.0.0-beta.1", "8.0", "latest", ""]) assert.equal(versionNumbers(version), undefined);
	assert.ok(compareVersions("7.10.0", "7.9.9") > 0);
	assert.ok(compareVersions("7.29.7", "8.0.0") < 0);
	assert.equal(compareVersions("1.2.3", "1.2.3"), 0);
	assert.ok(compareVersions("8.0.0-beta.1", "0.0.1") < 0);
	assert.equal(majorAccepted("^8.0.0", 7), false);
	assert.equal(majorAccepted("^7.0.0-0", 7), true);
	assert.equal(majorAccepted("^7.0.0 || ^8.0.0", 8), true);
	assert.equal(majorAccepted(">=6", 7), true);
	assert.equal(majorAccepted(">=8", 7), false);
	assert.equal(majorAccepted("<9", 7), true);
	assert.equal(majorAccepted("*", 7), true);
	assert.equal(releaseAgeDays(undefined), 3);
	assert.equal(releaseAgeDays("7"), 7);
	assert.equal(releaseAgeDays("0"), 0);
	assert.equal(releaseAgeDays("soon"), 3);
	assert.equal(releaseAgeDays("-2"), 3);
});

test("version fit: night 5's @babel/cli gets 7.29.7, the newest version that fits @babel/core 7 and Node 12", async () => {
	const calls: string[][] = [];
	const view = registry([
		{ version: "7.28.6", node: ">=6.9.0", peers: { "@babel/core": "^7.0.0-0" } },
		{ version: "7.29.7", node: ">=6.9.0", peers: { "@babel/core": "^7.0.0-0" } },
		{ version: "8.0.0", node: "^22.18.0 || >=24.11.0", peers: { "@babel/core": "^8.0.0" } },
		{ version: "8.1.8", node: "^22.18.0 || >=24.11.0", peers: { "@babel/core": "^8.0.0" } },
		{ version: "9.0.0-beta.2", node: ">=12" },
	], calls);
	const fit = await fitVersion("/tmp/winston", "@babel/cli", "7.28.3", "8.1.8", view, winston, NOW);
	assert.deepEqual(fit, { version: "7.29.7", passedOver: "8.1.8 needs Node 22+, but the project supports Node 12" });
	assert.equal(whyNot({ version: "8.1.8", peers: { "@babel/core": "^8.0.0", chalk: "^5.0.0" } }, winston, NOW, 3), "needs @babel/core ^8.0.0, but the project has @babel/core 7.29.21");
	assert.deepEqual(calls, [["@babel/cli@>7.28.3", "version", "engines", "peerDependencies"], ["@babel/cli", "time"]]);
	assert.ok(log().includes("Scout, @babel/cli: taking 7.29.7, the newest version that fits (8.1.8 needs Node 22+, but the project supports Node 12)"));

	// The answer is kept: the same question in the next round does not go to the registry again
	assert.deepEqual(await fitVersion("/tmp/winston", "@babel/cli", "7.28.3", "8.1.8", view, winston, NOW), fit);
	assert.equal(calls.length, 2);
});

test("version fit: night 5's rimraf has no version for Node 12, so there is no job instead of a failed install", async () => {
	const view = registry([{ version: "5.0.10", node: ">=14" }, { version: "6.1.6", node: "20 || >=22" }]);
	const fit = await fitVersion("/tmp/winston", "rimraf", "3.0.2", "6.1.6", view, winston, NOW);
	assert.deepEqual(fit, { passedOver: "6.1.6 needs Node 20+, but the project supports Node 12" });
	assert.ok(log().includes("Scout, rimraf: no newer version fits the project (6.1.6 needs Node 20+, but the project supports Node 12), so there is no update job for it"));
});

test("version fit: a release younger than the wait is passed over, and the setting turns the wait off", async () => {
	const candidates = [{ version: "2.4.0", published: NOW - 40 * 86400000 }, { version: "2.5.0", published: NOW - 86400000 }, { version: "2.5.1" }];
	const any = { installed: () => undefined };
	assert.deepEqual(pickVersion("2.3.0", candidates.slice(0, 2), any, NOW, 3), { version: "2.4.0", passedOver: "2.5.0 was released 1 day(s) ago, and NightTrace waits 3 days" });
	assert.deepEqual(pickVersion("2.3.0", candidates.slice(0, 2), any, NOW, 0), { version: "2.5.0", passedOver: undefined });
	// A release without a date cannot be judged by its age, so the other checks decide
	assert.deepEqual(pickVersion("2.3.0", candidates, any, NOW, 3), { version: "2.5.1", passedOver: undefined });
	assert.equal(whyNot(candidates[1], any, NOW, 1), undefined);
	assert.deepEqual(pickVersion("2.5.0", candidates.slice(0, 2), any, NOW, 3), { passedOver: undefined });

	process.env.NIGHT_RELEASE_AGE_DAYS = "0";
	try {
		const fit = await fitVersion("/tmp/fresh", "left-pad", "1.0.0", "1.1.0", registry([{ version: "1.1.0", days: 0 }]), any, NOW);
		assert.deepEqual(fit, { version: "1.1.0", passedOver: undefined });
	} finally {
		delete process.env.NIGHT_RELEASE_AGE_DAYS;
	}
	const waited = await fitVersion("/tmp/fresh2", "left-pad", "1.0.0", "1.1.0", registry([{ version: "1.1.0", days: 0 }]), any, NOW);
	assert.deepEqual(waited, { passedOver: "1.1.0 was released 0 day(s) ago, and NightTrace waits 3 days" });
});

test("version fit: pre-releases and versions above the newest release are never taken", () => {
	const answer = JSON.stringify([{ version: "3.1.0" }, { version: "3.2.0-rc.1" }, { version: "3.2.0" }, { version: "4.0.0" }, { name: "no version" }]);
	const times = JSON.stringify({ "3.1.0": daysAgo(30), "3.2.0": "not a date" });
	const candidates = readCandidates(answer, times, "3.2.0");
	assert.deepEqual(candidates.map((candidate: { version: string }) => candidate.version), ["3.1.0", "3.2.0-rc.1", "3.2.0"]);
	assert.deepEqual([candidates[0].published, candidates[2].published], [NOW - 30 * 86400000, undefined]);
	assert.equal(pickVersion("3.0.0", candidates, { installed: () => undefined }, NOW, 3).version, "3.2.0");
	assert.deepEqual(readCandidates("", "", "1.0.0"), []);
	assert.deepEqual(readCandidates(JSON.stringify({ version: "1.0.0" }), "", "1.0.0").length, 1);
});

test("version fit: an update never goes down a version, even when npm's newest tag is below the one in use", async () => {
	const calls: string[][] = [];
	const any = { installed: () => undefined };
	const fit = await fitVersion("/tmp/mathjs", "codecov", "3.8.3", "3.8.2", registry([{ version: "3.8.2" }], calls), any, NOW);
	assert.deepEqual(fit, { passedOver: "3.8.2 is older than 3.8.3, the version in use" });
	assert.equal(calls.length, 0);
	assert.ok(log().includes("Scout, codecov: no newer version fits the project (3.8.2 is older than 3.8.3, the version in use), so there is no update job for it"));
	// The same version is not a step down: a package that is named in package.json but not installed yet still gets its job
	assert.deepEqual(await fitVersion("/tmp/mathjs2", "codecov", "3.8.3", "3.8.3", registry([], calls), any, NOW), { version: "3.8.3" });
});

test("version fit: a registry that does not answer keeps the newest version", async () => {
	const any = { installed: () => undefined };
	const broken = async () => "this is not JSON";
	assert.deepEqual(await fitVersion("/tmp/offline", "debug", "4.3.0", "4.4.0", broken, any, NOW), { version: "4.4.0" });
	const silent = async () => "";
	assert.deepEqual(await fitVersion("/tmp/offline2", "debug", "4.3.0", "4.4.0", silent, any, NOW), { version: "4.4.0" });
	const failing = async () => { throw new Error("no network"); };
	assert.deepEqual(await fitVersion("/tmp/offline3", "debug", "", "4.4.0", failing, any, NOW), { version: "4.4.0" });

	// A package that is not installed yet has no version in use: only the newest release is looked at
	const calls: string[][] = [];
	assert.deepEqual(await fitVersion("/tmp/new", "debug", "", "4.4.0", registry([{ version: "4.4.0" }], calls), any, NOW), { version: "4.4.0", passedOver: undefined });
	assert.deepEqual(calls[0], ["debug@4.4.0", "version", "engines", "peerDependencies"]);
	rmSync(root, { recursive: true, force: true });
});
