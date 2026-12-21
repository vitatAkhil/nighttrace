/**
 * runCommand (src/run.ts), the one place where NightTrace starts another program.
 *   - a program that cannot be started gives exit code 127 and the reason; the night process does not crash
 *   - the result waits until all output is read, so a long output is never cut short
 *   - a program that runs too long is stopped and gives exit code 143
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";

const { runCommand } = await import("../dist/run.js");

test("runCommand: a program that cannot be started gives exit code 127 and says why", async () => {
	const result = await runCommand("/no/such/program-of-nighttrace", ["x"]);
	assert.equal(result.exitCode, 127);
	assert.equal(result.stdout, "");
	assert.match(result.stderr, /^.no.such.program-of-nighttrace could not be started: .*ENOENT/);
});

test("runCommand: the result holds the whole output, also when it is long", async () => {
	const result = await runCommand(process.execPath, ["-e", "process.stdout.write('x'.repeat(300000)); process.stderr.write('e'.repeat(70000)); process.exitCode = 3;"]);
	assert.deepEqual([result.exitCode, result.stdout.length, result.stderr.length], [3, 300000, 70000]);
});

test("runCommand: a program that runs longer than its time is stopped with exit code 143", async () => {
	const result = await runCommand(process.execPath, ["-e", "console.log('started'); setTimeout(() => {}, 60000);"], { timeout: 1500 });
	assert.equal(result.exitCode, 143);
	assert.equal(result.stdout.trim(), "started");
});
