#!/usr/bin/env node
/**
 * CLI entry point for NightTrace.
 * Reads config from .env, runs preflight checks, then executes the night shift.
 */
import { findTirion, findGit, findNpm, findGh, isForkRemote } from "./tools.js";
import { runCommand } from "./run.js";
import { resolve } from "node:path";
import { takeLock, releaseLock } from "./lock.js";
import { constants } from "node:os";
import { appendLog } from "./log.js";
import { RUNS_MARK, STILL_RUNNING_TEXT, logNow, stopNightPrograms } from "./leftovers.js";
import { sweepKilled } from "./fix-sessions.js";

const nightName = process.env.NIGHT_NAME ?? new Date().toISOString().slice(0, 10);
// Absolute, because Tirion runs inside the target folder and must still find the prompt and result files.
const runsDir = resolve(process.env.NIGHTTRACE_RUNS_DIR ?? "runs");

// ─── Parse --until override ─────────────────────────────────────────
function parseUntil(): string | undefined {
  const raw = process.argv.find((v, i, a) => a[i - 1] === "--until");
  if (!raw) return undefined;
  // Accept HH:MM or +<n>s / +<n>m (relative)
  if (!raw.match(/^\d{1,2}:\d{2}$/) && !raw.match(/^\+\d+(s|m)$/)) {
    console.error(`--until must be HH:MM or +N<s|m> (relative), got: ${raw}`);
    process.exit(1);
  }
  return raw;
}

// ─── Preflight ───────────────────────────────────────────────────────
async function preflight(target: string): Promise<void> {
  const errors: string[] = [];

  // tirion
  const tirionPath = findTirion();
  if (!tirionPath) {
    errors.push("tirion not found (set TIRION_BIN or install tirion)");
  }

  // git
  const gitPath = findGit();
  if (!gitPath) {
    errors.push("git not found");
  }

  // npm
  const npmPath = findNpm();
  if (!npmPath) {
    errors.push("npm not found");
  }

  // gh
  const ghPath = findGh();
  if (!ghPath) {
    errors.push("gh not found (install GitHub CLI)");
  }

  if (errors.length > 0) {
    console.error("preflight failed:");
    for (const e of errors) console.error(`  - ${e}`);
    process.exit(1);
  }

  // remote check – TARGET_REPO must be fork
  const targetRepo = process.env.TARGET_REPO;
  if (!targetRepo) {
    errors.push("TARGET_REPO not set in .env");
  } else if (!isForkRemote(targetRepo)) {
    errors.push(`TARGET_REPO must be a fork remote, got: ${targetRepo}`);
  }

  // remote check – read target folder's real origin remote and verify
  if (gitPath && target) {
    try {
      const result = await runCommand(gitPath, ["remote", "get-url", "origin"], { cwd: target, timeout: 10_000 });
      const remoteUrl = result.stdout.trim();
      if (remoteUrl && !isForkRemote(remoteUrl)) {
        errors.push(`target origin remote must be a fork, got: ${remoteUrl}`);
      }
    } catch {
      // if target doesn't have a remote yet, skip
    }
  }

  // time config – refuse bad NIGHT_STOP / NIGHT_LAST_JOB before any work
  try {
    const { validateTimeValues } = await import("./night.js");
    validateTimeValues();
  } catch (err: any) {
    errors.push(`bad time config: ${err.message}`);
  }

  if (errors.length > 0) {
    console.error("preflight failed:");
    for (const e of errors) console.error(`  - ${e}`);
    process.exit(1);
  }
}

// ─── Main ────────────────────────────────────────────────────────────
async function main(): Promise<void> {
  // One night at a time: stop at once when another night process holds the lock.
  const lockPath = `${runsDir}/night.lock`;
  const busy = takeLock(lockPath);
  if (busy) {
    console.error(`NightTrace did not start: ${busy}. Only one night runs at a time.`);
    process.exit(2);
  }
  process.on("exit", () => releaseLock(lockPath));

  // Stop what the stopped night left running (its Tirion and the command Tirion runs), before any work.
  // Then mark every program this night starts, so the next start or a stop signal can find them.
  const left = stopNightPrograms(runsDir);
  if (left.length > 0) {
    const programs = left.length === 1 ? "1 program" : `${left.length} programs`;
    await appendLog("NightTrace", `found ${programs} ${STILL_RUNNING_TEXT}: ${left.join(", ")}. Stopped them before going on.`);
  }
  await sweepKilled(`${runsDir}/${nightName}`);
  process.env[RUNS_MARK] = runsDir;
  for (const signal of STOP_SIGNALS) process.once(signal, () => stopNight(signal));

  // Skip preflight if requested (tests, etc.)
  if (process.env.NIGHTTRACE_SKIP_PREFLIGHT) {
    await runNight();
    return;
  }

  const target = process.argv.find((v, i, a) => a[i - 1] === "--target") ?? process.env.TARGET;
  if (!target) {
    console.error("--target required");
    process.exit(1);
  }

  await preflight(target);

  // The guard drill: the night starts only when every guard still stops the mistake it was written for (src/drill.ts).
  const { drillBeforeNight } = await import("./drill.js");
  const { evalBeforeNight } = await import("./drill-eval.js");
  const { doctorBeforeNight } = await import("./tirion-doctor.js");
  // What NightTrace knows about the repository before the first job (src/repo-map.ts). It never stops a night.
  const { mapBeforeNight } = await import("./repo-map.js");
  await mapBeforeNight(`${runsDir}/${nightName}`, target);
  const drillProblem = (await drillBeforeNight(`${runsDir}/${nightName}`)) ?? (await (await import("./lesson-guard.js")).lessonDrillBeforeNight(`${runsDir}/${nightName}`)) ?? (await evalBeforeNight(`${runsDir}/${nightName}`)) ?? (await doctorBeforeNight(`${runsDir}/${nightName}`, target));
  if (drillProblem) {
    console.error(`NightTrace did not start: ${drillProblem}`);
    process.exit(4);
  }

  await runNight();
}

/** The signals that stop a night: a closed terminal, Ctrl+C, and kill. */
const STOP_SIGNALS = ["SIGHUP", "SIGINT", "SIGTERM"] as const;
type StopSignal = (typeof STOP_SIGNALS)[number];
const SIGNAL_TEXT: Record<StopSignal, string> = {
  SIGHUP: "SIGHUP (the terminal was closed)",
  SIGINT: "SIGINT (Ctrl+C)",
  SIGTERM: "SIGTERM (kill)",
};

/**
 * Stop Tirion and the programs it started, write one log line, and exit at once, so nothing new starts.
 * The saved state stays as it is: the next start goes on from the last finished step.
 */
function stopNight(signal: StopSignal): void {
  const stopped = stopNightPrograms(runsDir);
  const what = stopped.length > 0 ? `stopped ${stopped.join(", ")}` : "no other program was running";
  logNow("NightTrace", `got ${SIGNAL_TEXT[signal]}: ${what}. The saved state is kept: start the night again to go on.`);
  process.exit(128 + constants.signals[signal]);
}

async function runNight(): Promise<void> {
  const { runNight: executeNight } = await import("./night.js");
  const target = process.argv.find((v, i, a) => a[i - 1] === "--target") ?? process.env.TARGET;
  if (!target) {
    console.error("--target required");
    process.exit(1);
  }
  const until = parseUntil();
  await executeNight(`${runsDir}/${nightName}`, target, until);
}

main().catch((e) => {
  console.error("nightcrew fatal:", e);
  process.exit(1);
});
