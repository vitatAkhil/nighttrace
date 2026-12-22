/**
 * Why npm refused an install (src/npm-reason.ts).
 *   - npm's ERESOLVE output of night 5 becomes one line: what the package needs and what the project has
 *   - another npm error gives its code
 *   - no output gives the plain words
 *   - the Brief still counts every such reason as "failed to install", and the Lead does not remember it
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";

const { npmReason } = await import("../dist/npm-reason.js");
const { skipSummary } = await import("../dist/brief-facts.js");
const { lastingReason } = await import("../dist/remembered.js");

const LINE_BREAK = String.fromCharCode(10);

/** What npm 10 printed in night 5 for @babel/cli@8.1.8 on the winston fork. */
const ERESOLVE = [
	"npm error code ERESOLVE",
	"npm error ERESOLVE unable to resolve dependency tree",
	"npm error",
	"npm error While resolving: winston@3.19.0",
	"npm error Found: @babel/core@7.29.21",
	"npm error node_modules/@babel/core",
	'npm error   dev @babel/core@"^7.24.0" from the root project',
	"npm error",
	"npm error Could not resolve dependency:",
	'npm error peer @babel/core@"^8.0.0" from @babel/cli@8.1.8',
	"npm error node_modules/@babel/cli",
	'npm error   dev @babel/cli@"8.1.8" from the root project',
	"npm error",
	"npm error Fix the upstream dependency conflict, or retry",
	"npm error this command with --force or --legacy-peer-deps",
].join(LINE_BREAK);

test("npm reason: a peer conflict says what the package needs and what the project has", () => {
	assert.equal(npmReason(ERESOLVE, "@babel/cli@8.1.8"), "npm install failed: @babel/cli@8.1.8 needs @babel/core@^8.0.0, but the project has @babel/core@7.29.21");
	const old = ERESOLVE.split("npm error").join("npm ERR!");
	assert.equal(npmReason(old, "@babel/cli@8.1.8"), "npm install failed: @babel/cli@8.1.8 needs @babel/core@^8.0.0, but the project has @babel/core@7.29.21");
	const noFound = ERESOLVE.split(LINE_BREAK).filter((line) => !line.includes("Found: ")).join(LINE_BREAK);
	assert.equal(npmReason(noFound, "@babel/cli@8.1.8"), "npm install failed: @babel/cli@8.1.8 needs @babel/core@^8.0.0");
});

test("npm reason: another npm error gives its code, and no output gives the plain words", () => {
	const notFound = ["npm error code E404", "npm error 404 Not Found - GET https://registry.npmjs.org/no-such-package-here"].join(LINE_BREAK);
	assert.equal(npmReason(notFound, "no-such-package-here@1.0.0"), "npm install failed (E404)");
	const noPeerLine = ["npm error code ERESOLVE", "npm error ERESOLVE could not resolve"].join(LINE_BREAK);
	assert.equal(npmReason(noPeerLine, "a@2.0.0"), "npm install failed (ERESOLVE)");
	assert.equal(npmReason("", "a@2.0.0"), "npm install failed");
	assert.equal(npmReason("Killed", "a@2.0.0"), "npm install failed");
});

test("npm reason: the Brief still counts it as failed to install, and the Lead tries the job again in a later night", () => {
	const reasons = [`gave-up: ${npmReason(ERESOLVE, "@babel/cli@8.1.8")}`, `gave-up: ${npmReason("", "a@2.0.0")}`, "rimraf@6.1.6 needs Node 20+, but the project supports Node 12"];
	assert.equal(skipSummary(reasons), "2 failed to install, 1 needs a newer Node");
	// The peer may be updated by another job, so this give-up is not a lasting one
	assert.equal(lastingReason(reasons[0]), false);
	assert.equal(lastingReason(reasons[2]), true);
});
