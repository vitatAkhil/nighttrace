import { test } from "node:test";
import assert from "node:assert";
import { isForkRemote } from "../dist/tools.js";

test("NightTrace may work on the winston fork, and not on the upstream repository", () => {
	assert.ok(isForkRemote("vitatAkhil/winston"));
	assert.ok(isForkRemote("https://github.com/vitatAkhil/winston.git"));
	assert.ok(!isForkRemote("winstonjs/winston"));
});