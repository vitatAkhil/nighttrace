import { test } from "node:test";
import assert from "node:assert";
import { isForkRemote } from "../dist/tools.js";

test("NightTrace may work on the mathjs fork, and not on the upstream repository", () => {
	assert.ok(isForkRemote("vitatAkhil/mathjs"));
	assert.ok(isForkRemote("https://github.com/vitatAkhil/mathjs.git"));
	assert.ok(isForkRemote("https://github.com/vitatAkhil/CyberChef.git"));
	assert.ok(!isForkRemote("https://github.com/gchq/CyberChef.git"));
	assert.ok(!isForkRemote("josdejong/mathjs"));
	assert.ok(!isForkRemote("https://github.com/josdejong/mathjs.git"));
});