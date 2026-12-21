/**
 * Shared subprocess runner — used by both jobs.ts and scout.ts.
 * Fixes SonarQube duplicated-code alert by extracting the common
 * spawn + timeout + capture pattern.
 */
import { spawn } from "node:child_process";

export interface RunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

/**
 * The only settings that programs running a target repository's code may see
 * (npm install and its install scripts, npm test, npm outdated, npm view).
 * NightTrace's own settings from .env (the Gmail, Slack, Discord and SonarQube keys)
 * are never passed on to them.
 * NODE_TEST_CONTEXT is set only while NightTrace's own tests run; it stops a target's
 * node --test from running NightTrace's tests again when a test uses NightTrace as the target.
 */
export const REPO_ENV_KEYS = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "TZ", "TMPDIR", "TERM", "NODE_TEST_CONTEXT"];

/** A copy of env that keeps only REPO_ENV_KEYS. */
export function repoEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = {};
  for (const key of REPO_ENV_KEYS) {
    if (env[key] !== undefined) clean[key] = env[key];
  }
  return clean;
}

export function runCommand(
  prog: string,
  args: string[],
  opts?: { cwd?: string; env?: NodeJS.ProcessEnv; timeout?: number },
): Promise<RunResult> {
  const timeout = opts?.timeout ?? 30_000;
  return new Promise((resolve) => {
    let resolved = false;
    const stdoutParts: string[] = [];
    const stderrParts: string[] = [];
    const child = spawn(prog, args, {
      cwd: opts?.cwd,
      env: opts?.env,
    });

    const tid = setTimeout(() => {
      if (!resolved) {
        resolved = true;
        child.kill("SIGKILL");
        resolve({ exitCode: 143, stdout: stdoutParts.join(""), stderr: stderrParts.join("") });
      }
    }, timeout);

    child.stdout.on("data", (d: Buffer) => stdoutParts.push(d.toString()));
    child.stderr.on("data", (d: Buffer) => stderrParts.push(d.toString()));
    child.on("exit", (code) => {
      if (resolved) return;
      resolved = true;
      clearTimeout(tid);
      resolve({ exitCode: code ?? 1, stdout: stdoutParts.join(""), stderr: stderrParts.join("") });
    });
  });
}
