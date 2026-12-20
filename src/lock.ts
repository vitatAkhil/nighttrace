/**
 * One night at a time: a lock file in the runs folder holds the process id of the running night.
 * A second night process that starts while the first one still runs stops at once, so two nights
 * never work on the same repository together. A lock left by a process that is no longer running
 * (a crash or a power cut) is taken over.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** True when a NightTrace night process with this id is running. */
export function isNightProcess(pid: number): boolean {
	if (!Number.isInteger(pid) || pid <= 0) return false;
	try {
		process.kill(pid, 0);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code !== "EPERM") return false;
	}
	try {
		// After a reboot the same id can belong to another program: only a night process counts.
		return readFileSync(`/proc/${pid}/cmdline`, "utf8").includes("cli.js");
	} catch {
		// No /proc (not Linux): trust the process id.
		return true;
	}
}

/** The process id in the lock file, or 0 when there is no readable lock. */
export function lockOwner(lockPath: string): number {
	try {
		const pid = Number.parseInt(readFileSync(lockPath, "utf8").trim(), 10);
		return Number.isInteger(pid) ? pid : 0;
	} catch {
		return 0;
	}
}

/** Create the lock file only if it does not exist yet. Returns false when it exists. */
function createLock(lockPath: string, pid: number): boolean {
	try {
		writeFileSync(lockPath, `${pid}\n`, { flag: "wx" });
		return true;
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "EEXIST") return false;
		throw err;
	}
}

/**
 * Take the lock for this process. Returns undefined when this process holds the lock,
 * or the reason when another night process that is still running holds it.
 */
export function takeLock(lockPath: string, pid: number = process.pid, alive: (pid: number) => boolean = isNightProcess): string | undefined {
	mkdirSync(dirname(lockPath), { recursive: true });
	if (createLock(lockPath, pid)) return undefined;
	const owner = lockOwner(lockPath);
	if (owner === pid) return undefined;
	if (owner && alive(owner)) return `another night process (pid ${owner}) is running`;
	// The lock is left from a process that stopped (a crash or a power cut): take it over.
	rmSync(lockPath, { force: true });
	return createLock(lockPath, pid) ? undefined : "another night process took the lock at the same moment";
}

/** Give the lock back, if this process holds it. */
export function releaseLock(lockPath: string, pid: number = process.pid): void {
	if (lockOwner(lockPath) === pid) rmSync(lockPath, { force: true });
}