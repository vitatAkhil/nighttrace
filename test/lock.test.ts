import { test } from "node:test";
import assert from "node:assert";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { takeLock, releaseLock, lockOwner } from "../dist/lock.js";

function withLock(run: (lock: string) => void): void {
	const dir = mkdtempSync(join(tmpdir(), "nighttrace-lock-"));
	try {
		run(join(dir, "night.lock"));
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

test("takeLock takes a free lock and writes the process id", () => {
	withLock((lock) => {
		assert.strictEqual(takeLock(lock, 111, () => true), undefined);
		assert.strictEqual(lockOwner(lock), 111);
	});
});

test("takeLock refuses while another night process is running", () => {
	withLock((lock) => {
		takeLock(lock, 111, () => true);
		assert.match(takeLock(lock, 222, () => true) ?? "", /another night process \(pid 111\)/);
		assert.strictEqual(lockOwner(lock), 111);
	});
});

test("takeLock takes over a lock left by a process that stopped", () => {
	withLock((lock) => {
		writeFileSync(lock, "111\n");
		assert.strictEqual(takeLock(lock, 222, () => false), undefined);
		assert.strictEqual(lockOwner(lock), 222);
	});
});

test("releaseLock removes only this process's lock", () => {
	withLock((lock) => {
		takeLock(lock, 111, () => true);
		releaseLock(lock, 222);
		assert.ok(existsSync(lock));
		releaseLock(lock, 111);
		assert.ok(!existsSync(lock));
	});
});