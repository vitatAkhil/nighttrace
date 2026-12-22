/**
 * The time in the night log must not depend on the time zone of the machine that runs NightTrace.
 * It did: on a machine set to Indian time, 22:03 IST was written as 16:33+05:30, and three tests failed.
 * Each case here starts a fresh Node process with its own TZ, the way another machine would run it.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

const LOG_MODULE = new URL("../dist/log.js", import.meta.url).href;
const CODE = `import(${JSON.stringify(LOG_MODULE)}).then((m) => console.log(m.toIsoWithTz(new Date("2026-12-22T16:33:07.900Z"))))`;

/** The log time of 16:33:07.9 UTC, written on a machine in one zone for a night in another. */
function logTime(machineZone: string, nightZone: string): string {
	const env = { ...process.env, TZ: machineZone, NIGHT_TZ: nightZone };
	return execFileSync(process.execPath, ["-e", CODE], { env, encoding: "utf8" }).trim();
}

test("the log time is the same on a UTC, an Indian and a New York machine", () => {
	for (const machineZone of ["UTC", "Asia/Kolkata", "America/New_York"]) {
		assert.equal(logTime(machineZone, "Asia/Kolkata"), "2026-12-22T22:03:07+05:30", `machine in ${machineZone}`);
	}
});

test("a night in another zone gets that zone's time and offset on any machine", () => {
	assert.equal(logTime("Asia/Kolkata", "America/New_York"), "2026-12-22T11:33:07-05:00");
	assert.equal(logTime("America/New_York", "UTC"), "2026-12-22T16:33:07+00:00");
	assert.equal(logTime("Asia/Kolkata", "Europe/Berlin"), "2026-12-22T17:33:07+01:00");
});