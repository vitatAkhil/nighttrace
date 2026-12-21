/**
 * Switched-off checks (src/switched-off.ts): a fix must not turn off the thing that would show the problem.
 *   - a look-away comment added in any file is refused; one that is removed or only moves is allowed
 *   - a test switched off, a removed test, a deleted test file and a longer timeout are refused
 *   - a test switched back on, a renamed test, a shorter timeout and a new test with its own timeout are allowed
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";

const { LOOK_AWAY, switchedOffReason } = await import("../dist/switched-off.js");

const LINE_BREAK = String.fromCharCode(10);
const head = (file: string) => [`diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`, "@@ -10,3 +10,3 @@"];
/** A diff of one file: the removed lines, then the added lines. */
const diff = (file: string, removed: string[], added: string[]) => [...head(file), ...removed.map((l) => `-${l}`), ...added.map((l) => `+${l}`)].join(LINE_BREAK);

test("switched off: a look-away comment added to code or to a test is refused, whichever checker it speaks to", () => {
	assert.equal(LOOK_AWAY[0].length, 7);
	for (const word of LOOK_AWAY) {
		const reason = switchedOffReason(diff("src/a.js", ["  const n = parseInt(text)"], [`  const n = parseInt(text) // ${word}`]));
		assert.match(reason, /^it adds a comment that tells a checker to look away/, word);
		assert.ok(reason.includes(`${word} in src/a.js`), word);
	}
	assert.match(switchedOffReason(diff("test/a.test.js", [], ["  /* eslint-disable no-unused-vars */"])), /eslint-disable in test[/]a.test.js/);
});

test("switched off: a look-away comment that is removed, or that only moves with its line, is allowed", () => {
	const marker = LOOK_AWAY[0];
	assert.equal(switchedOffReason(diff("src/a.js", [`  const n = parseInt(text) // ${marker}`], ["  const n = Number.parseInt(text, 10)"])), undefined);
	assert.equal(switchedOffReason(diff("src/a.js", [`  return a == b // ${marker}`], [`  return a === b // ${marker}`])), undefined);
	const moved = [diff("src/a.js", [`  go() // ${marker}`], []), diff("src/b.js", [], [`  go() // ${marker}`])].join(LINE_BREAK);
	assert.equal(switchedOffReason(moved), undefined);
});

test("switched off: a test or a group that is skipped, or made the only one, is refused", () => {
	const cases = ["  it.skip('rounds', function () {", "  test.only('rounds', () => {", "describe.skip('round', function () {", "  it.todo('rounds')", "  xit('rounds', function () {", "    this.skip()"];
	for (const line of cases) {
		const reason = switchedOffReason(diff("test/unit-tests/round.test.js", ["  it('rounds', function () {"], [line]));
		assert.match(reason, /^it switches a test off, or leaves only one test on, in test[/]unit-tests[/]round.test.js/, line);
	}
	const long = switchedOffReason(diff("test/a.test.js", [], ["  it.skip('a very long name of a test that goes on and on and on and on and on', function () {"]));
	assert.match(long, /on and on and [.]{3}[)], so fewer tests run$/);
});

test("switched off: a test switched back on and a renamed test are allowed, and code files are not read as tests", () => {
	assert.equal(switchedOffReason(diff("test/a.test.js", ["  it.skip('rounds', function () {"], ["  it('rounds', function () {"])), undefined);
	assert.equal(switchedOffReason(diff("test/a.test.js", ["  it('rounds', function () {"], ["  it('rounds to two places', function () {"])), undefined);
	assert.equal(switchedOffReason(diff("src/a.js", ["  it('x', go)"], ["  queue.skip('x')"])), undefined);
	assert.equal(switchedOffReason(diff("test/a.test.js", ["    assert.ok(pattern.test(text))"], ["    assert.ok(text.length > 0)"])), undefined);
	assert.equal(switchedOffReason(""), undefined);
});

test("switched off: fewer tests are refused, with the number", () => {
	const one = switchedOffReason(diff("test/a.test.js", ["  it('handles NaN', function () {", "    go(NaN)", "  })"], []));
	assert.equal(one, "it removes 1 test(s) or group(s) of tests, so fewer tests run");
	const two = switchedOffReason(diff("test/a.test.js", ["describe('edge cases', function () {", "  test('a', go)", "  test('b', go)"], ["  test('a and b', go)"]));
	assert.equal(two, "it removes 2 test(s) or group(s) of tests, so fewer tests run");
});

test("switched off: a deleted test file is refused in any folder, a deleted code file is not", () => {
	const gone = (file: string) => [`diff --git a/${file} b/${file}`, "deleted file mode 100644", `--- a/${file}`, "+++ /dev/null", "@@ -1,2 +0,0 @@", "-const a = 1", "-go(a)"].join(LINE_BREAK);
	assert.equal(switchedOffReason(gone("packages/core/src/round.spec.ts")), "it deletes a test file (packages/core/src/round.spec.ts), so those tests no longer run");
	assert.match(switchedOffReason([gone("test/a.test.js"), gone("test/b.test.js")].join(LINE_BREAK)), /test[/]a.test.js, test[/]b.test.js/);
	assert.equal(switchedOffReason(gone("src/old.js")), undefined);
});

test("switched off: a longer timeout is refused, a shorter one and a new test with its own timeout are allowed", () => {
	const file = "test/a.test.js";
	assert.equal(
		switchedOffReason(diff(file, ["    this.timeout(2000)"], ["    this.timeout(60_000)"])),
		"it gives a test more time in test/a.test.js (60000 ms, before: 2000 ms), so a slow test passes without a fix",
	);
	assert.match(switchedOffReason(diff(file, [], ["    this.timeout(10000)"])), /10000 ms, before: no timeout of its own/);
	assert.match(switchedOffReason(diff(file, [], ["jest.setTimeout(30000)"])), /30000 ms/);
	assert.match(switchedOffReason(diff(file, ["  test('slow', { timeout: 500 }, go)"], ["  test('slow', { timeout: 5000 }, go)"])), /5000 ms, before: 500 ms/);
	assert.equal(switchedOffReason(diff(file, ["    this.timeout(60000)"], ["    this.timeout(2000)"])), undefined);
	assert.equal(switchedOffReason(diff(file, [], ["  it('is slow by nature', function () {", "    this.timeout(10000)", "  })"])), undefined);
	assert.equal(switchedOffReason(diff(file, ["    setTimeout(done, 10)"], ["    setTimeout(done, 50)"])), undefined);
	assert.equal(switchedOffReason(diff("src/a.js", ["  const timeout: number = 100"], ["  const timeout: number = 9000"])), undefined);
});
