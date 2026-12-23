/** Main's quality gate red on new duplicated lines becomes entries for the Scout's list; a failed read gives none. */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { GATE_RULE, duplicationIssues, gateIssueKey, readGateIssues } from "../dist/gate-jobs.js";

const FILE = "src/utils/bignumber/bitwise.js";
const TEXT = "Main's quality gate fails: new duplicated lines are 4.8% (limit 3%). Remove the 2 duplicated new line(s) in this file by reusing the code that is already there";
const ISSUE = { key: "gate-dup-src-utils-bignumber-bitwise-js", type: "CODE_SMELL", severity: "MAJOR", file: FILE, rule: GATE_RULE, message: TEXT };

/** A stand-in for SonarQube: the gate's duplication status, one measured file, and the addresses that were asked. */
function fakeSonar(status: string, measure: object, asked: string[]): typeof fetch {
	const conditions = [{ status: "ERROR", metricKey: "new_coverage" }, { status, metricKey: "new_duplicated_lines_density", errorThreshold: "3", actualValue: "4.761904761904762" }];
	const fetchFn = async (url: string) => {
		asked.push(url);
		return { ok: true, status: 200, json: async () => (url.includes("/qualitygates/") ? { projectStatus: { conditions } } : { components: [{ path: FILE, measures: [measure] }] }) };
	};
	return fetchFn as unknown as typeof fetch;
}

test("the key is safe in a branch name", () => assert.equal(gateIssueKey("src/a b/c_d.test.js"), "gate-dup-src-a-b-c-d-test-js"));

test("no failed condition gives no entry", () => assert.deepEqual(duplicationIssues(undefined, [{ path: FILE, lines: 2 }]), []));

test("the files with the most lines come first, at most max, and never a file with 0 lines", () => {
	const files = [{ path: "z.js", lines: 0 }, { path: "c.js", lines: 2 }, { path: "b.js", lines: 2 }, { path: "a.js", lines: 1 }, { path: "d.js", lines: 9 }];
	assert.deepEqual(duplicationIssues({}, files).map((i) => i.file), ["d.js", "b.js", "c.js"]);
	assert.deepEqual(duplicationIssues({}, files, 9).map((i) => i.file), ["d.js", "b.js", "c.js", "a.js"]);
	assert.deepEqual(duplicationIssues({ actualValue: "4.761904761904762", errorThreshold: "3" }, [{ path: FILE, lines: 2 }]), [ISSUE]);
});

test("readGateIssues: a gate red on duplication gives one entry, in both shapes of the answer", async () => {
	for (const measure of [{ periods: [{ value: "2" }] }, { period: { value: "2" } }]) assert.deepEqual(await readGateIssues("me_fork", fakeSonar("ERROR", measure, [])), [ISSUE]);
});

test("readGateIssues: no entry when duplication passes, the read fails or there is no project key", async () => {
	const asked: string[] = [];
	assert.deepEqual(await readGateIssues("me_fork", fakeSonar("OK", {}, asked)), []);
	assert.equal(asked.length, 1, "the files are not asked for");
	assert.deepEqual(await readGateIssues("me_fork", (async () => { throw new Error("no network"); }) as unknown as typeof fetch), []);
	assert.deepEqual(await readGateIssues("", fakeSonar("ERROR", {}, asked)), []);
	assert.equal(asked.length, 1, "nothing is asked without a project key");
});