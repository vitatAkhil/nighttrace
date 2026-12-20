import { test } from "node:test";
import assert from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readStarts, recordStart, hoursSinceFirstStart, startLines } from "../dist/starts.js";

function withDir(run: (dir: string) => void): void {
	const dir = mkdtempSync(join(tmpdir(), "nighttrace-starts-"));
	try {
		run(dir);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

test("readStarts gives an empty list when nothing is saved", () => {
	withDir((dir) => {
		assert.deepStrictEqual(readStarts(dir), []);
	});
});

test("recordStart keeps every start, oldest first", () => {
	withDir((dir) => {
		recordStart(dir, { at: "2026-12-20T11:33:30+05:30", ms: 1000, pid: 11 });
		const list = recordStart(dir, { at: "2026-12-20T14:04:01+05:30", ms: 2000, pid: 22 });
		assert.strictEqual(list.length, 2);
		assert.deepStrictEqual(readStarts(dir).map((s) => s.pid), [11, 22]);
	});
});

test("hoursSinceFirstStart counts from the first start, not from the last one", () => {
	const starts = [
		{ at: "a", ms: 0, pid: 11 },
		{ at: "b", ms: 9 * 3600000, pid: 22 },
	];
	assert.strictEqual(hoursSinceFirstStart(starts, 19.5 * 3600000), "19.5");
	assert.strictEqual(hoursSinceFirstStart([], 5000), "0.0");
});

test("startLines names the first start and each restart", () => {
	const lines = startLines([
		{ at: "11:33", ms: 0, pid: 11 },
		{ at: "14:04", ms: 1, pid: 22 },
	]);
	assert.deepStrictEqual(lines, ["- 11:33: the night started", "- 14:04: started again after the process stopped (restart 1)"]);
});