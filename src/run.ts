/**
 * Shared subprocess runner — used by both jobs.ts and scout.ts.
 * Fixes SonarQube duplicated-code alert by extracting the common
 * spawn + timeout + capture pattern.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readlinkSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export interface RunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

/**
 * The only settings that programs running a target repository's code may see
 * (npm install and its install scripts, npm test, npm outdated, npm view).
 * NightTrace's own settings from .env (the Gmail, Slack, Discord and SonarQube keys)
 * are never passed on to them; runRepoCommand also hides the login files on disk from them.
 * NODE_TEST_CONTEXT is set only while NightTrace's own tests run; it stops a target's
 * node --test from running NightTrace's tests again when a test uses NightTrace as the target.
 * NIGHTTRACE_RUNS is the mark by which a night finds the programs a stopped night left running (leftovers.ts).
 */
export const REPO_ENV_KEYS = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "TZ", "TMPDIR", "TERM", "NODE_TEST_CONTEXT", "NIGHTTRACE_RUNS"];

/** A copy of env that keeps only REPO_ENV_KEYS. */
export function repoEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return keepOnly(env, REPO_ENV_KEYS);
}

/**
 * The settings Tirion may see: REPO_ENV_KEYS, plus where Ollama listens and where programs keep their own
 * settings. Tirion runs a target's code too (npm test), so NightTrace's keys from .env never reach it.
 */
export const AGENT_ENV_KEYS = [...REPO_ENV_KEYS, "OLLAMA_HOST", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME"];

/** A copy of env that keeps only AGENT_ENV_KEYS, for Tirion's Omega sandbox. */
export function agentEnv(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  return keepOnly(env, AGENT_ENV_KEYS) as Record<string, string>;
}

function keepOnly(env: NodeJS.ProcessEnv, keys: string[]): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = {};
  for (const key of keys) {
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
    // A program that cannot be started (not found, not allowed) gives an error event and no exit code
    child.on("error", (err) => {
      if (resolved) return;
      resolved = true;
      clearTimeout(tid);
      resolve({ exitCode: 127, stdout: stdoutParts.join(""), stderr: `${stderrParts.join("")}${prog} could not be started: ${err.message}` });
    });
    // "close" comes after all output is read; "exit" can come while output is still on its way
    child.on("close", (code) => {
      if (resolved) return;
      resolved = true;
      clearTimeout(tid);
      resolve({ exitCode: code ?? 1, stdout: stdoutParts.join(""), stderr: stderrParts.join("") });
    });
  });
}

/** NightTrace's own .env (the Gmail, Slack and SonarQube keys), next to the dist folder this file runs from. */
const NIGHTTRACE_ENV = join(fileURLToPath(new URL("..", import.meta.url)), ".env");

/** Whether bubblewrap could start a command here, by its path: checked once. */
const bwrapWorks = new Map<string, boolean>();

/**
 * Bubblewrap, which runs a target's commands with the logins hidden. Undefined when it is missing, when it
 * cannot start a command here (some systems forbid the user namespaces it needs) or when NIGHTTRACE_SANDBOX=off.
 */
export function findBwrap(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env.NIGHTTRACE_SANDBOX === "off") return undefined;
  const bwrap = env.BWRAP_BIN ?? "/usr/bin/bwrap";
  if (!existsSync(bwrap)) return undefined;
  if (!bwrapWorks.has(bwrap)) {
    const probe = spawnSync(bwrap, [...rootArgs(env.HOME ?? ""), "--", "true"], { timeout: 10_000 });
    bwrapWorks.set(bwrap, probe.status === 0);
  }
  return bwrapWorks.get(bwrap) ? bwrap : undefined;
}

function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * bubblewrap arguments that rebuild "/" from its top-level entries on bubblewrap's own empty root. Inside the
 * sandbox's user namespace, root's folders look like another account's, and Tirion will not keep its files under
 * one. On this root, "/" and the folder that holds home belong to this user, and that folder shows home only.
 */
export function rootArgs(home: string, root = "/"): string[] {
  const top = home.split("/")[1] ?? "";
  const args: string[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.name === top) continue;
    const path = `/${entry.name}`;
    if (entry.isSymbolicLink()) args.push("--symlink", readlinkSync(join(root, entry.name)), path);
    else if (entry.isDirectory()) args.push("--dev-bind", path, path);
    else if (entry.isFile()) args.push("--ro-bind", path, path);
  }
  if (top) args.push("--dir", `/${top}`, "--bind", home, home);
  return args;
}

/** How repoSandbox runs a program; every field has a default. */
export interface SandboxOptions {
  /** The bubblewrap program, or "" to run the program as it is. Default: findBwrap(). */
  bwrap?: string;
  /** The home folder whose login folders and files are hidden. Default: HOME. */
  home?: string;
  /** NightTrace's .env. Default: the one beside the dist folder. */
  ownEnvFile?: string;
  /**
   * Stop the program when the process that started it stops, or when bubblewrap is stopped (a command's
   * timeout). For npm commands. Tirion is left to the night's own stop handling (leftovers.ts).
   */
  dieWithParent?: boolean;
}

/**
 * The command that runs prog inside bubblewrap. The machine looks the same, except that the folders and files
 * that hold logins are empty: GitHub's (~/.config/gh), the SSH keys (~/.ssh), npm's, git's and netrc's login
 * files, and NightTrace's .env. Without bubblewrap, prog runs as it is.
 */
export function repoSandbox(prog: string, args: string[], opts: SandboxOptions = {}): { prog: string; args: string[] } {
  const bwrap = opts.bwrap ?? findBwrap();
  const home = opts.home ?? process.env.HOME ?? "";
  const ownEnvFile = opts.ownEnvFile ?? NIGHTTRACE_ENV;
  if (!bwrap) return { prog, args };
  const hide: string[] = [];
  const dirs = home ? [`${home}/.config/gh`, `${home}/.ssh`] : [];
  for (const dir of dirs.filter(isDir)) hide.push("--tmpfs", dir);
  const files = home ? [`${home}/.npmrc`, `${home}/.git-credentials`, `${home}/.netrc`, ownEnvFile] : [ownEnvFile];
  for (const file of files.filter(isFile)) hide.push("--ro-bind", "/dev/null", file);
  const tie = opts.dieWithParent ? ["--die-with-parent"] : [];
  return { prog: bwrap, args: [...rootArgs(home), ...hide, ...tie, "--new-session", "--", prog, ...args] };
}

/** Run a target repository's command (npm install, npm test, npm outdated) with repoEnv's settings, inside repoSandbox. */
export function runRepoCommand(prog: string, args: string[], opts: { cwd: string; timeout?: number }): Promise<RunResult> {
  const sandboxed = repoSandbox(prog, args, { dieWithParent: true });
  return runCommand(sandboxed.prog, sandboxed.args, { cwd: opts.cwd, env: repoEnv(), timeout: opts.timeout });
}
