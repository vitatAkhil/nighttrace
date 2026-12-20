import { test } from "node:test";
import assert from "node:assert";
import { autoMergeMode } from "../dist/auto-merge.js";

test("auto-merge is off unless AUTO_MERGE is low-risk", () => {
	assert.equal(autoMergeMode(undefined), "off");
	assert.equal(autoMergeMode(""), "off");
	assert.equal(autoMergeMode("off"), "off");
	assert.equal(autoMergeMode("yes"), "off");
	assert.equal(autoMergeMode("low-risk"), "low-risk");
	assert.equal(autoMergeMode(" low-risk "), "low-risk");
});