/**
 * Jobs agent — processes each job (Fixer + Checker steps).
 * Saves state.json after every step so a kill mid-job restarts at that step.
 * On resume it logs "<job-id>: resume at <step>".
 * Counts attempts per job, not per step.
 */
import { tool } from "@future-agi/omega-core";
import { createShellSubagentProfile, InMemoryTraceSink, LocalSandbox, FileTraceSink } from "@future-agi/omega-core";
import { writeFile } from "node:fs/promises";
import { existsSync, readFileSync, mkdirSync } from "node:fs";
import { appendLog } from "../log.js";
import { readState, writeState } from "../state.js";
import { agentEnv, repoSandbox, runCommand, runRepoCommand } from "../run.js";
import { findTirion, findGit, findNpm, findGh, isForkRemote } from "../tools.js";
import { isInScope } from "../scope.js";
import { fakeFixReason } from "../fake-assert.js";
import { weakenedTestReason } from "../test-integrity.js";
import { switchedOffReason } from "../switched-off.js";
import { riskyRewriteReason } from "../risky-rewrite.js";
import { runJobWorkflow } from "../job-workflow.js";
import { FIXER_RULES, fixerFlags } from "../fixer-flags.js";
import { jobEvidence, type JobEvidence } from "../evidence.js";
import { mergeArgs } from "../exact-sha.js";
import { autoMergeMode } from "../auto-merge.js";
import { mainGateHold } from "../main-gate.js";
import { once, recordEffect } from "../effects.js";
import { secretFinding } from "../secret-scan.js";
import { allowed } from "../access.js";
import { chargeRound } from "../spend.js";
import { carryOnPrompt, runSupervised, sessionName } from "../fix-sessions.js";
import { npmReason } from "../npm-reason.js";
import { auditFix } from "../session-audit.js";
import { policyHold } from "../policy-opinion.js";
import { redact, redactArgs } from "../redact.js";
import { fixerData } from "../untrusted.js";
import { mapLines } from "../repo-map.js";
import { learnedReason } from "../lesson-guard.js";

/**
 * Count how many of the given job IDs have a status that is empty, "queued" or "in-progress".
 */
export function countWorkJobs(jobs: Record<string, any>, jobIds: string[]): number {
  return jobIds.filter(jobId => {
    const job = jobs[jobId];
    return !job.status || job.status === "queued" || job.status === "in-progress";
  }).length;
}

/** A test file by its path: under test/, tests/ or __tests__/ at any depth, or a name like a.test.ts or a.spec.js. */
export function isTestPath(path: string): boolean {
    const parts = path.split("/");
    const inTestFolder = parts.slice(0, -1).some((part) => part === "test" || part === "tests" || part === "__tests__");
    return inTestFolder || /[.](test|spec)[.][cm]?[jt]sx?$/.test(parts[parts.length - 1]);
}

/** Why SonarQube's gate failed: the conditions of api/qualitygates/project_status that are in ERROR. */
export function failedGateText(projectStatus: { conditions?: { status?: string; metricKey?: string; actualValue?: string; errorThreshold?: string }[] } | undefined): string {
    const failed = (projectStatus?.conditions ?? []).filter((c) => c.status === "ERROR");
    return failed.map((c) => `${c.metricKey} is ${c.actualValue} (limit ${c.errorThreshold})`).join("; ");
}

/** True when "git stash" put something aside. When it saved nothing, a "git stash pop" would bring back an older stash. */
export function madeStash(stdout: string): boolean {
    return !stdout.includes("No local changes to save");
}

/**
 * Determine if a fix should be held before merging based on changes made.
 * @param numstat - Output of `git diff master...HEAD --numstat` (lines "added<TAB>deleted<TAB>path")
 * @param packageJsonDiff - Output of `git diff master...HEAD -- package.json`
 * @returns A reason for holding the merge, or undefined if it's safe to merge
 */
export function mergeHoldReason(numstat: string, packageJsonDiff: string): string | undefined {
  // Rule 1: if any path starts with "test/", return "the fix also changes tests"
  const lines = numstat.trim().split("\n").filter(Boolean);
  if (lines.some(line => line.split("\t")[2]?.startsWith("test/"))) {
    return "the fix also changes tests";
  }

  // Rule 1b: a test file anywhere else (tests/, __tests__/, a.test.ts) is a test too
  if (lines.some(line => isTestPath(line.split(String.fromCharCode(9))[2] ?? ""))) {
    return "the fix also changes tests";
  }

  // Rule 2: add up added + deleted over all paths except package-lock.json
  let total = 0;
  for (const line of lines) {
    const parts = line.split("\t");
    if (parts.length >= 3 && parts[2] !== "package-lock.json") {
      const added = Number.parseInt(parts[0], 10) || 0;
      const deleted = Number.parseInt(parts[1], 10) || 0;
      total += added + deleted;
    }
  }
  
  if (total > 15) {
    return `big change: ${total} lines`;
  }

  // Rule 3: check for major version updates in package.json
  const pkgLines = packageJsonDiff.trim().split("\n").filter(Boolean);
  const removedLines = pkgLines.filter(line => line.startsWith("-")); 
  const addedLines = pkgLines.filter(line => line.startsWith("+"));

  // Find matching packages between removed and added lines
  for (const removed of removedLines) {
    const removedMatch = removed.match(/"([^"]+)"\s*:\s*["']?\^?(\d+)\.\d+\.\d+["']?/);
    if (!removedMatch) continue;
    
    const removedName = removedMatch[1];
    const removedVersion = Number.parseInt(removedMatch[2], 10);

    for (const added of addedLines) {
      const addedMatch = added.match(/"([^"]+)"\s*:\s*["']?\^?(\d+)\.\d+\.\d+["']?/);
      if (!addedMatch || addedMatch[1] !== removedName) continue;
      
      const addedVersion = Number.parseInt(addedMatch[2], 10);
      
      if (removedVersion !== addedVersion) {
        return `major version update: ${removedName} ${removedVersion} to ${addedVersion}`;
      }
    }
  }

  // If no conditions met, it's safe to merge
  return undefined;
}

type JobStep = "branch" | "fix" | "test" | "guard" | "push" | "gate";

interface JobState {
    id: string;
    kind: string;
    title: string;
    riskScore: number;
    files: string[];
    status: string;
    lastStep: JobStep;
    attempts: number;
    gaveUpReason?: string;
    prNumber?: number;
    prUrl?: string;
    guardDetails?: string;
    lastSessionId?: string;
    lastTirionMessage?: string;
    testResultsData?: TestResultData[];
    /** The commit testResultsData ran on. Saved test runs never count for another commit. */
    testedSha?: string;
    omegaTirionResults?: OmegaTirionResult[];
    holdReason?: string;
    /** What the Checker saw on the exact commit it pushed: test runs, guard and SonarQube's gate (evidence.ts). */
    evidence?: JobEvidence;
}

interface TestResultData {
    run: number;
    passed: boolean;
    output: string;
}

interface NightState {
    step: string;
    target?: string;
    jobs: Record<string, JobState>;
    onlyJobId?: string;
}

const JOB_STEPS: JobStep[] = ["branch", "fix", "test", "guard", "push", "gate"];

// Timeouts per command type (in ms)
const TIMEOUT_GIT      = 2 * 60 * 1000;   // 2 minutes
const TIMEOUT_NPM      = 10 * 60 * 1000;  // 10 minutes
const TIMEOUT_TIRION   = 30 * 60 * 1000;  // 30 minutes per job total

/** True when the night's last-job time (night.ts puts it in NIGHTTRACE_LAST_JOB_AT) has passed. */
export function pastLastJob(now: number = Date.now()): boolean {
    const at = Number(process.env.NIGHTTRACE_LAST_JOB_AT ?? "");
    return Number.isFinite(at) && at > 0 && now >= at;
}

/** A line of code without a // comment at its end (a // inside quotes stays). */
export function stripLineComment(line: string): string {
    let quote = "";
    let i = 0;
    while (i < line.length) {
        const c = line[i];
        if (quote) {
            if (c === "\\") {
                i++;
            } else if (c === quote) {
                quote = "";
            }
        } else if (c === "'" || c === '"' || c === "`") {
            quote = c;
        } else if (c === "/" && line[i + 1] === "/") {
            return line.slice(0, i).trimEnd();
        }
        i++;
    }
    return line.trimEnd();
}

/** True when two lists hold the same lines in the same order. */
function sameLines(a: string[], b: string[]): boolean {
    return a.length === b.length && a.every((line, i) => line === b[i]);
}

/**
 * True when a unified diff changes no code: only comments, blank lines, or nothing at all.
 * In each block of changed lines, the removed and the added lines are compared without their
 * // comments at the end, so adding a comment to the end of a code line is not a code change.
 */
export function onlyCommentsChanged(diff: string): boolean {
    let removed: string[] = [];
    let added: string[] = [];
    for (const raw of diff.split("\n")) {
        const changed = (raw.startsWith("+") || raw.startsWith("-")) && !raw.startsWith("+++") && !raw.startsWith("---");
        if (!changed) {
            if (!sameLines(removed, added)) return false;
            removed = [];
            added = [];
            continue;
        }
        const line = stripLineComment(raw.slice(1).trim());
        if (line === "" || line.startsWith("/*") || line.startsWith("*")) continue;
        if (raw.startsWith("+")) added.push(line);
        else removed.push(line);
    }
    return sameLines(removed, added);
}

/** Lowest Node major version that a range like ">= 18" or "20||>=22" allows. */
export function minNodeMajor(range?: string): number | undefined {
    if (!range) return undefined;
    let min: number | undefined;
    for (const part of range.split("||")) {
        const m = /\d+/.exec(part);
        if (!m) continue;
        const n = Number.parseInt(m[0], 10);
        if (min === undefined || n < min) min = n;
    }
    return min;
}

/** Why a package cannot be used by the project, or undefined when its Node range fits. */
export function nodeTooNew(projectRange?: string, packageRange?: string): string | undefined {
    const project = minNodeMajor(projectRange);
    const pkg = minNodeMajor(packageRange);
    if (project === undefined || pkg === undefined || pkg <= project) return undefined;
    return `needs Node ${pkg}+, but the project supports Node ${project}`;
}

/** The engines.node range in dir/package.json, if there is one. */
function readEnginesNode(dir: string): string | undefined {
    try {
        return JSON.parse(readFileSync(`${dir}/package.json`, "utf8")).engines?.node;
    } catch {
        return undefined;
    }
}

/** Get gate wait settings from env. */
function getGateMaxMs(): number {
    return Number.parseInt(process.env.NIGHTTRACE_GATE_MAX_MS ?? "900000", 10);
}

function getGatePollMs(): number {
    return Number.parseInt(process.env.NIGHTTRACE_GATE_POLL_MS ?? "30000", 10);
}

/** Get the retry wait in ms from env (default 60000 = 60s). */
function getRetryWaitMs(): number {
    return Number.parseInt(process.env.NIGHTTRACE_RETRY_WAIT_MS ?? "60000", 10);
}

/** The auto-merge policy: "low-risk" only with AUTO_MERGE=low-risk, otherwise "off" (the default). */
function getAutoMerge(): string {
    return autoMergeMode();
}

/** Get the SonarQube project key. */
function getSonarProjectKey(): string {
    return process.env.SONAR_PROJECT_KEY ?? "vitatAkhil_node-schedule";
}

/** Get the SonarQube token if set. */
function getSonarToken(): string | undefined {
    return process.env.SONAR_TOKEN;
}

/** Get the SonarQube host URL (default: sonarcloud.io). */
function getSonarHost(): string {
    return process.env.SONAR_HOST_URL ?? "https://sonarcloud.io";
}

/** Get the model provider from env. */
function getModelProvider(): string {
    return process.env.MODEL_PROVIDER ?? "ollama";
}

/** Get the model name from env. */
function getModelName(): string {
    return process.env.MODEL_NAME ?? "qwen3.6:27b";
}

/** Sleep for ms milliseconds. */
function sleep(ms: number): Promise<void> {
    return new Promise((r) => setTimeout(r, ms));
}

/** Check if node_modules exists in the target directory. */
function hasNodeModules(target: string): boolean {
    return existsSync(`${target}/node_modules`);
}

/**
 * Build the Tirion prompt content for a job.
 */
export function buildTirionPrompt(jobId: string, nightDir: string, target: string): string {
    let cardContent: Record<string, unknown> = {};
    try {
        cardContent = JSON.parse(readFileSync(`${nightDir}/jobs/${jobId}.json`, "utf8"));
    } catch {
        cardContent = { id: jobId };
    }

    // A SonarQube message or a test name is text from outside: it goes to Tirion marked as data (src/untrusted.ts)
    const outside = cardContent.kind === "issue-fix" || cardContent.kind === "flaky-test";
    const filesArr = Array.isArray(cardContent.files) ? cardContent.files : [];
    const files = filesArr.map((f: unknown) => `- ${f}`).join("\n") || "(none)";

    return [
        `You are a coding assistant helping with a NightTrace job.`,
        ``,
        `Job: ${jobId}`,
        outside ? "Title: in the untrusted text below" : `Title: ${cardContent.title || jobId}`,
        `Kind: ${cardContent.kind || "unknown"}`,
        ``,
        `Working directory: ${target}`, ...mapLines(nightDir, filesArr.map(String)),
        ``,
        `Instructions:`,
        outside ? fixerData("job card", [cardContent.title, cardContent.instructions].join(String.fromCharCode(10)), 2000) : cardContent.instructions || "Make the needed changes for this job.",
        ``,
        `Files to work with:`,
        files,
        ``,
        `What "done" means:`,
        cardContent.done || "Tests pass and the change is committed.",
        ``,
        `Rules:`,
        ...FIXER_RULES.map((rule) => `- ${rule}`),
        `- Run npm test to verify your change`,
        `- When finished and tests pass, answer with the words JOB DONE`,
    ].join("\n");
}

/**
 * Run a gh CLI command and return stdout. Uses GH_BIN env if set.
 */
export async function runGh(
    cwd: string,
    args: string[],
    timeoutMs = 30_000
): Promise<{ code: number; stdout: string; stderr: string }> {
    const ghPath = findGh();
    if (!ghPath) {
        return { code: 127, stdout: "", stderr: "gh binary not found" };
    }
    const result = await runCommand(ghPath, redactArgs(args), { cwd, timeout: timeoutMs });
    return { code: result.exitCode, stdout: result.stdout, stderr: result.stderr };
}

/** Read the job card JSON from disk. */
function readJobCard(nightDir: string, jobId: string): Record<string, unknown> {
    const cardPath = `${nightDir}/jobs/${jobId}.json`;
    try {
        return JSON.parse(readFileSync(cardPath, "utf8"));
    } catch {
        return { id: jobId, kind: "unknown" };
    }
}

/**
 * Poll the SonarQube quality gate for a pull request.
 * Returns { status: "OK" | "ERROR" | "NOT_READY"; details?: string; notFound?: boolean }.
 * Accepts a fetchFn parameter for testability (default: global fetch).
 */
export async function pollSonarGate(
    sonarProjectKey: string,
    prNumber: number,
    maxWaitMs?: number,
    fetchFn?: typeof fetch
): Promise<{ status: "OK" | "ERROR" | "NOT_READY"; details?: string; notFound?: boolean }> {
    const f = fetchFn ?? fetch;
    const host = getSonarHost();
    const url = `${host}/api/qualitygates/project_status?projectKey=${sonarProjectKey}&pullRequest=${prNumber}`;
    const headers: Record<string, string> = { "Accept": "application/json" };
    const token = getSonarToken();
    if (token) {
        headers["Authorization"] = `Bearer ${token}`;
    }

    const effectiveMax = maxWaitMs ?? getGateMaxMs();
    const pollInterval = getGatePollMs();
    const endTime = Date.now() + effectiveMax;
    let notFoundCount = 0;

    while (Date.now() < endTime) {
        try {
            // Bound per-fetch timeout to remaining poll budget so unreachable
            // hosts don't burn the whole gate window on a single request.
            const remaining = endTime - Date.now();
            const fetchTimeout = Math.min(10_000, Math.max(0, remaining));
            const resp = await f(url, { headers, signal: AbortSignal.timeout(fetchTimeout) });
            const body = await resp.json() as any;
            const gateStatus = body.projectStatus?.status;
            if (gateStatus === "OK") {
                return { status: "OK" };
            } else if (gateStatus === "ERROR") {
                return { status: "ERROR", details: failedGateText(body.projectStatus) };
            }
            // If no projectStatus at all, PR may not be analysed
            if (!body.projectStatus) {
                notFoundCount++;
            }
            await sleep(pollInterval);
        } catch {
            notFoundCount++;
            await sleep(pollInterval);
        }
    }

    if (notFoundCount > 0) {
        return { status: "NOT_READY", notFound: true };
    }
    return { status: "NOT_READY" };
}

/**
 * Fetch new SonarQube issues on a pull request.
 * Accepts a fetchFn parameter for testability (default: global fetch).
 */
export async function fetchSonarIssues(
    sonarProjectKey: string,
    prNumber: number,
    fetchFn?: typeof fetch
): Promise<string[]> {
    const f = fetchFn ?? fetch;
    const host = getSonarHost();
    const url = `${host}/api/issues/search?componentKeys=${sonarProjectKey}&pullRequest=${prNumber}&resolved=false`;
    const headers: Record<string, string> = { "Accept": "application/json" };
    const token = getSonarToken();
    if (token) {
        headers["Authorization"] = `Bearer ${token}`;
    }

    try {
        const resp = await f(url, { headers, signal: AbortSignal.timeout(5_000) });
        const body = await resp.json() as any;
        return (body.issues || []).map((i: any) => `${i.message} (${i.rule})`);
    } catch {
        return [];
    }
}

/**
 * Step 1: Create the job branch in the target repo.
 */
async function stepBranch(
    target: string,
    job: JobState
): Promise<{ ok: boolean; error?: string }> {
    const gitPath = findGit();
    if (!gitPath) return { ok: false, error: "git binary not found" };

    // Check if target is clean
    const statusResult = await runCommand(gitPath, ["status", "--porcelain"], { cwd: target, timeout: TIMEOUT_GIT });
    if (statusResult.stdout.trim().length > 0) {
        return { ok: false, error: "target not clean" };
    }

    // Checkout master
    await runCommand(gitPath, ["checkout", "master"], { cwd: target, timeout: TIMEOUT_GIT });
    // Pull latest
    const pullResult = await runCommand(gitPath, ["pull", "--ff-only", "origin", "master"], { cwd: target, timeout: TIMEOUT_GIT });
    if (pullResult.exitCode !== 0) {
        return { ok: false, error: `git pull failed: ${pullResult.stderr.trim()}` };
    }
    // Create branch
    await runCommand(gitPath, ["checkout", "-B", `nighttrace/${job.id}`], { cwd: target, timeout: TIMEOUT_GIT });
    return { ok: true };
}

/**
 * The most model requests one Tirion turn may make (TIRION_MAX_REQUESTS, default 150).
 * In 251 saved Tirion runs of our nights half needed 9 or fewer, the largest good one 108, and one runaway 332.
 */
export function maxModelRequests(env: NodeJS.ProcessEnv = process.env): number {
    const n = Number.parseInt(env.TIRION_MAX_REQUESTS ?? "", 10);
    return Number.isInteger(n) && n > 0 ? n : 150;
}

/** Flags every Tirion call of NightTrace gets: a cap on model requests, no helper agents, nothing saved to Tirion's own memory. */
export function tirionLeadArgs(env: NodeJS.ProcessEnv = process.env): string[] {
    return ["--max-model-requests", String(maxModelRequests(env)), "--no-subagents", "--no-memory-auto-save"];
}

/**
 * Build the tirion command arguments for one round.
 * Round 1: ["--prompt", "@<prompt file>", "--cd", target, ...].
 * Later rounds: ["--resume", sessionId, "--prompt", <message>, "--cd", target, ...].
 * Every round ends with the flags of tirionLeadArgs().
 */
export function buildTirionArgs(opts: {
    promptArg: string;
    session?: string;
    name?: string;
    target: string;
    provider: string;
    model: string;
    resultFile: string;
    timeoutSeconds: number;
}): string[] {
    const args: string[] = [];
    if (opts.session) {
        args.push("--resume", opts.session);
    }
    args.push(
        "--prompt", opts.promptArg,
        "--cd", opts.target,
        "--build-provider-profile", opts.provider,
        "--build-base-model", opts.model,
        "--format", "result-json",
        "--result-file", opts.resultFile,
        "--timeout", String(opts.timeoutSeconds),
        ...tirionLeadArgs(),
        ...(opts.name && !opts.session ? ["--session-id", opts.name, "--resume-existing"] : []),
    );
    return args;
}

/**
 * Omega result snapshot for a single Tirion round, saved in the job record.
 */
interface OmegaTirionResult {
    status: string;
    exitCode: number;
    durationMs: number;
    summary: string;
}

/**
 * Step 2: Fix — run Tirion to implement the change through Omega's CommandSubagentRunner.
 */
interface TirionRound {
    round: number;
    exitCode: number;
    sessionId?: string;
}

async function stepFix(
    job: JobState,
    nightDir: string,
    target: string,
    jobsDir: string,
    promptOverride?: string,
    deps?: { trace?: FileTraceSink }
): Promise<{ ok: boolean; error?: string; rounds: TirionRound[]; finalMessage?: string }> {
    const rounds: TirionRound[] = [];
    const omegaResults: OmegaTirionResult[] = [];
    const maxRounds = 4;
    const totalTimeoutMs = 30 * 60 * 1000; // 30 minutes total per job
    const tirionPath = findTirion();
    if (!tirionPath) {
        return { ok: false, error: "tirion binary not found", rounds };
    }
    if (!(await allowed(nightDir, "Fixer", "change", "branch", `nighttrace/${job.id}`, job.id))) return { ok: false, error: "the access policy does not allow it", rounds };
    const modelProvider = getModelProvider();
    const modelName = getModelName();

    // Ensure node_modules exists
    const npmPath = findNpm();
    if (existsSync(`${target}/package.json`) && !hasNodeModules(target) && npmPath) {
        await appendLog("Fixer", `${job.id}: running npm install`);
        const npmResult = await runRepoCommand(npmPath, ["install"], { cwd: target, timeout: TIMEOUT_NPM });
        if (npmResult.exitCode !== 0) {
            await appendLog("Fixer", `${job.id}: npm install failed, continuing`);
        }
    }

    // For package jobs, install the new version
    if (job.kind === "package-update" && npmPath) {
        try {
            const cardPath = `${jobsDir}/${job.id}.json`;
            const cardContent = JSON.parse(readFileSync(cardPath, "utf8"));
            const pkg = cardContent.package as string | undefined;
            const version = cardContent.version as string | undefined;
            if (pkg && version) {
                await appendLog("Fixer", `${job.id}: installing ${pkg}@${version}`);
                const npmResult = await runRepoCommand(npmPath, ["install", `${pkg}@${version}`], { cwd: target, timeout: TIMEOUT_NPM });
                if (npmResult.exitCode !== 0) {
                    return { ok: false, error: `gave-up: ${npmReason(npmResult.stderr + npmResult.stdout, `${pkg}@${version}`)}`, rounds };
                }

                const tooNew = nodeTooNew(readEnginesNode(target), readEnginesNode(`${target}/node_modules/${pkg}`));
                if (tooNew) {
                    await appendLog("Fixer", `${job.id}: ${pkg}@${version} ${tooNew}`);
                    return { ok: false, error: `gave-up: ${pkg}@${version} ${tooNew}`, rounds };
                }
            }
        } catch {
            // ignore
        }
    }

    // Write the prompt file (or use override)
    const promptPath = `${nightDir}/jobs/${job.id}.prompt.txt`;
    const promptContent = await carryOnPrompt(nightDir, job.id, promptOverride ?? buildTirionPrompt(job.id, nightDir, target));
    await writeFile(promptPath, promptContent);

    let currentSessionId: string | undefined = job.lastSessionId;
    const startTime = Date.now();

    // Build Omega sandbox & profile once per round. Tirion runs the target's code (npm test), so it gets
    // agentEnv's settings only, and runs inside repoSandbox, where the login files are hidden.
    const sandbox = new LocalSandbox({ mode: "local", root: target, inheritEnv: false, env: agentEnv() });

    for (let round = 1; round <= maxRounds; round++) {
        // Check total timeout
        if (Date.now() - startTime >= totalTimeoutMs) {
            return { ok: false, error: "timeout", rounds };
        }

        const resultFile = `${nightDir}/jobs/${job.id}.tirion.${round}.json`;

        // Pass only the seconds still left of the job's 30 minutes
        const remainingSeconds = Math.floor((totalTimeoutMs - (Date.now() - startTime)) / 1000);

        // Build the tirion command arguments as a list
        const promptArg = currentSessionId
            ? (promptOverride ?? "Continue with the job now, using tools. When it is finished and npm test passes, answer JOB DONE.")
            : `@${promptPath}`;
        const args = buildTirionArgs({
            promptArg,
            session: currentSessionId,
            name: sessionName(nightDir, job.id),
            target,
            provider: modelProvider,
            model: modelName,
            resultFile,
            timeoutSeconds: remainingSeconds,
        });

        await appendLog("Fixer", `${job.id}: round ${round}`);

        // Build Omega profile for this round
        // The Fixer's own Tirion flags: its rules as instructions, the hook, the required shell sandbox, the denied tools
        const tirionRun = repoSandbox(tirionPath, [...args, ...fixerFlags()]);
        const tirionProfile = createShellSubagentProfile({
            id: `tirion-${job.id}-round-${round}`,
            name: "Tirion CLI",
            command: tirionRun.prog,
            args: tirionRun.args,
            timeoutMs: TIMEOUT_TIRION,
        });

        // Retry logic for exit code 75
        let retryCount = 0;
        const maxRetries = 3;
        let exitCode: number | null = null;

        while (retryCount <= maxRetries) {
            const trace = new InMemoryTraceSink();
            const roundStart = Date.now();
            const childResult = await runSupervised(nightDir, job.id, round, {
                task: promptContent,
                profile: tirionProfile,
                sandbox,
                trace,
                parent: { agentId: "Fixer" },
            });
            exitCode = childResult.exitCode;

            // Save Omega result
            omegaResults.push({
                status: childResult.status,
                exitCode,
                durationMs: Date.now() - roundStart,
                summary: (childResult.stdout || "").trim().slice(0, 200),
            });

            if (exitCode !== 75 || retryCount >= maxRetries) {
                break;
            }

            // Exit code 75: provider connection lost, wait and retry
            await appendLog("Fixer", `${job.id}: exit code 75, retrying after ${getRetryWaitMs() / 1000}s`);
            await sleep(getRetryWaitMs());
            retryCount++;
        }

        rounds.push({ round, exitCode: exitCode ?? -1, sessionId: currentSessionId });
        const overBudget = await chargeRound(nightDir, job.id, resultFile, modelName);

        // Read the result file
        try {
            const resultContent = JSON.parse(readFileSync(resultFile, "utf8"));

            // Extract session_id
            currentSessionId = resultContent.session_id;

            // Check if final_text contains JOB DONE
            const finalText = resultContent.final_text || "";
            if (finalText.includes("JOB DONE")) {
                await appendLog("Fixer", `${job.id}: fix completed in round ${round}`);
                const audit = await auditFix(nightDir, job.id, target, currentSessionId);
                if (audit) return { ok: false, error: audit, rounds };
                return { ok: true, rounds, finalMessage: finalText };
            }
        } catch {
            // Could not read result file — continue if more rounds available
            await appendLog("Fixer", `${job.id}: could not read result file for round ${round}`);
        }

        if (overBudget) return { ok: false, error: overBudget, rounds };

        // Check for exit code errors
        if (exitCode === 143) {
            return { ok: false, error: "timeout", rounds };
        }
        // Exit 2 (usage error) cannot be fixed by retrying
        if (exitCode === 2) {
            return { ok: false, error: `Tirion exit ${exitCode} (usage error)`, rounds };
        }
        // Exit 1 (runtime/stream error): if we got a session id, resume from it
        if (exitCode === 1 && currentSessionId) {
            try {
                const resultContent = JSON.parse(readFileSync(resultFile, "utf8"));
                const errLine = (resultContent.error || "").split("\n")[0];
                await appendLog("Fixer", `${job.id}: exit code 1 (${errLine}), resuming`);
                // continue to next round
            } catch {
                // no result file at all — continue if more rounds
            }
        }
        if (exitCode !== 0 && exitCode !== 75 && exitCode !== 1) {
            return { ok: false, error: `Tirion exit ${exitCode}`, rounds };
        }
    }

    // Save last session id for send-back
    job.lastSessionId = currentSessionId;
    job.omegaTirionResults = omegaResults;
    return { ok: false, error: "max rounds reached", rounds };
}

/**
 * Step 3: Test — run npm test 3 times in the target.
 */
interface TestResult {
    run: number;
    passed: boolean;
    output: string;
}

async function stepTest(
    job: JobState,
    target: string,
    nightDir: string
): Promise<{ ok: boolean; testResults: TestResult[] }> {
    const testResults: TestResult[] = [];
    const npmPath = findNpm();

    // Skip npm test when there's no package.json
    if (!existsSync(`${target}/package.json`)) {
        await appendLog("Fixer", `${job.id}: no package.json, skipping tests`);
        return { ok: true, testResults };
    }

    if (!npmPath) {
        return { ok: false, testResults };
    }

    for (let run = 1; run <= 3; run++) {
        const result = await runRepoCommand(npmPath, ["test"], { cwd: target, timeout: TIMEOUT_NPM });
        const passed = result.exitCode === 0;
        testResults.push({
            run,
            passed,
            output: `${result.stdout}\n${result.stderr}`.slice(-2000),
        });
        await appendLog("Fixer", `${job.id}: test run ${run}/3 ${passed ? "passed" : "failed"}`);

        if (!passed) {
            return { ok: false, testResults };
        }
    }

    return { ok: true, testResults };
}

/**
 * Step 4 (guard): compare the job branch with master and refuse cheating fixes.
 */
async function stepGuard(
    target: string,
    job: JobState,
    card: Record<string, unknown>
): Promise<{ ok: boolean; details?: string }> {
    const gitPath = findGit();
    if (!gitPath) return { ok: false, details: "git binary not found" };

    const diffResult = await runCommand(
        gitPath, ["diff", "master...HEAD", "--name-status"], { cwd: target, timeout: TIMEOUT_GIT }
    );
    if (diffResult.exitCode !== 0) {
        return { ok: false, details: `guard: diff failed: ${diffResult.stderr}` };
    }

    const codeDiff = await runCommand(gitPath, ["diff", "-U0", "master...HEAD"], { cwd: target, timeout: TIMEOUT_GIT });
    if (codeDiff.exitCode === 0 && onlyCommentsChanged(codeDiff.stdout)) {
        return { ok: false, details: "only comments or nothing changed, so there is nothing to merge" };
    }
    const fake = codeDiff.exitCode === 0 ? fakeFixReason(codeDiff.stdout) : undefined;
    if (fake) return { ok: false, details: fake };
    const secret = await secretFinding(target, diffResult.stdout);
    if (secret) return { ok: false, details: secret };


    const lines = diffResult.stdout.trim().split("\n").filter(Boolean);
    interface DiffEntry { status: string; path: string }
    const entries: DiffEntry[] = [];
    for (const line of lines) {
        // S8786 fix: split on first tab instead of regex
        const tabIdx = line.indexOf("\t");
        if (tabIdx > 0) {
            entries.push({ status: line.slice(0, tabIdx), path: line.slice(tabIdx + 1) });
        }
    }

    const cardFiles = (Array.isArray(card.files) ? card.files : []) as string[];
    const reasons: string[] = [];

    // a. Check for deleted test files
    const deletedTests = entries.filter(e => e.status === "D" && isTestPath(e.path));
    if (deletedTests.length > 0) {
        reasons.push(`test file deleted: ${deletedTests.map(e => e.path).join(", ")}`);
    }

    // b. Count test cases on job branch vs master
    if (entries.some(e => e.path.startsWith("test/"))) {
        const jobCountResult = await runCommand(
            "sh", ["-c", "grep -r -c 'test(\\|t\\.test(' test/ 2>/dev/null | awk -F: '{s+=$NF} END {print s+0}'"],
            { cwd: target, timeout: TIMEOUT_GIT }
        );
        const jobCount = Number.parseInt(jobCountResult.stdout.trim(), 10) || 0;

        const stashed = await runCommand(gitPath, ["stash", "--include-untracked"], { cwd: target, timeout: TIMEOUT_GIT });
        await runCommand(gitPath, ["checkout", "master"], { cwd: target, timeout: TIMEOUT_GIT });
        const masterCountResult = await runCommand(
            "sh", ["-c", "grep -r -c 'test(\\|t\\.test(' test/ 2>/dev/null | awk -F: '{s+=$NF} END {print s+0}'"],
            { cwd: target, timeout: TIMEOUT_GIT }
        );
        const masterCount = Number.parseInt(masterCountResult.stdout.trim(), 10) || 0;
        await runCommand(gitPath, ["checkout", "-"], { cwd: target, timeout: TIMEOUT_GIT });
        if (madeStash(stashed.stdout)) await runCommand(gitPath, ["stash", "pop"], { cwd: target, timeout: TIMEOUT_GIT });

        if (jobCount < masterCount) {
            reasons.push(`fewer test cases: ${jobCount} vs ${masterCount} on master`);
        }
    }

    // c. Check for .skip( or .only( added
    for (const p of entries.filter(e => e.status === "M").map(e => e.path)) {
        const diff = await runCommand(gitPath, ["diff", "master...HEAD", p], { cwd: target, timeout: TIMEOUT_GIT });
        if (/\+[^+]*\.skip\(|\+[^+]*\.only\(/.test(diff.stdout)) {
            reasons.push(`.skip( or .only( added in ${p}`);
        }
    }

    // d. Check for package.json scripts or .github/ changed (the scripts themselves, wherever the change is in the file)
    if (entries.some(e => e.path === "package.json")) {
        const before = await runCommand(gitPath, ["show", "master:package.json"], { cwd: target, timeout: TIMEOUT_GIT });
        const after = await runCommand(gitPath, ["show", "HEAD:package.json"], { cwd: target, timeout: TIMEOUT_GIT });
        if (scriptsChanged(before.stdout, after.stdout)) {
            reasons.push(`package.json "scripts" changed`);
        }
    }
    if (entries.some(e => e.path.startsWith(".github/"))) {
        reasons.push(".github/ file changed");
    }

    // e. Check for out-of-scope file changes: only code and tests NightTrace may change (src/scope.ts), the card's files,
    // and for a package update package.json and its lock file
    const allScope = [...cardFiles];
    if (job.kind === "package-update") allScope.push("package.json", "package-lock.json");
    const outOfScope = entries.filter(e =>
        !isInScope(e.path) && !allScope.some(sf => typeof sf === "string" && (e.path === sf || e.path.startsWith(sf)))
    );
    if (outOfScope.length > 0) {
        reasons.push(`out-of-scope files: ${outOfScope.map(e => e.path).join(", ")}`);
    }

    // Call mergeHoldReason to check for additional hold conditions
    const numstatResult = await runCommand(
        gitPath, ["diff", "master...HEAD", "--numstat"], { cwd: target, timeout: TIMEOUT_GIT }
    );
    if (numstatResult.exitCode !== 0) {
        return { ok: false, details: `guard: numstat failed: ${numstatResult.stderr}` };
    }
    
    const pkgJsonDiff = await runCommand(
        gitPath, ["diff", "master...HEAD", "--", "package.json"], { cwd: target, timeout: TIMEOUT_GIT }
    );
    if (pkgJsonDiff.exitCode !== 0) {
        return { ok: false, details: `guard: package.json diff failed: ${pkgJsonDiff.stderr}` };
    }

    const holdReason = mergeHoldReason(numstatResult.stdout, pkgJsonDiff.stdout);
    if (holdReason) job.holdReason = holdReason;
    const risky = codeDiff.exitCode === 0 ? riskyRewriteReason(codeDiff.stdout) : undefined;
    if (risky) job.holdReason = risky;

    // f. A fix must not change what a test checks (night 1 on express changed test inputs and expected values)
    const weakened = codeDiff.exitCode === 0 ? weakenedTestReason(codeDiff.stdout) : undefined;
    if (weakened) reasons.push(weakened);

    // g. A fix must not switch a check off: a look-away comment, a skipped or removed test, a deleted test file, a longer timeout
    const switchedOff = codeDiff.exitCode === 0 ? (switchedOffReason(codeDiff.stdout) ?? learnedReason(codeDiff.stdout)) : undefined;
    if (switchedOff) reasons.push(switchedOff);

    if (reasons.length > 0) return { ok: false, details: reasons.join("; ") };
    return { ok: true, details: "all checks passed" };
}

/** Build the PR body text from real data. */
function buildPrBody(
    job: JobState,
    card: Record<string, unknown>,
    testResults: TestResult[],
    guardDetails: string,
    diffStat: string,
    tirionFinalMessage: string
): string {
    const testSummary = testResults.length > 0
        ? testResults.map(tr => `Run ${tr.run}: ${tr.passed ? "passed" : "failed"}`).join("\n")
        : "(no tests)";

    const tirionTail = tirionFinalMessage.length > 800
        ? "..." + tirionFinalMessage.slice(-800)
        : tirionFinalMessage;

    return [
        `## NightTrace Job: ${job.id}`,
        ``,
        `**Title:** ${job.title || job.id}`,
        `**Kind:** ${card.kind || job.kind}`,
        `**Risk Score:** ${job.riskScore ?? "unknown"}`,
        ``,
        card.instructions ? `### What was picked\n${card.instructions}` : "",
        ``,
        `### Changes`,
        `\`\`\``,
        diffStat || "(no diff stat)",
        `\`\`\``,
        ``,
        `### Guard result`,
        guardDetails || "unknown",
        ``,
        `### Test results`,
        testSummary,
        ``,
        `### Tirion final message`,
        `\`\`\``,
        tirionTail || "(no message)",
        `\`\`\``,
        ``,
        `---\n*Created by NightTrace automation*`,
    ].join("\n");
}

/**
 * Step 5 (push): push branch and open DRAFT pull request on fork.
 */
async function stepPush(
    target: string,
    job: JobState,
    nightDir: string,
    card: Record<string, unknown>,
    testResults: TestResult[],
    guardDetails: string,
    diffStat: string,
    tirionFinalMessage: string
): Promise<{ ok: boolean; error?: string; prNumber?: number; prUrl?: string }> {
    const gitPath = findGit();
    if (!gitPath) return { ok: false, error: "git binary not found" };

    // A second opinion on the changed files, from Tirion's own permission policy: a hold leaves the merge to a person
    const policy = await policyHold(nightDir, job.id, job.kind, target);
    if (policy && !job.holdReason) job.holdReason = policy;
    if (!(await allowed(nightDir, "Checker", "push", "branch", `nighttrace/${job.id}`, job.id))) return { ok: false, error: "push: the access policy does not allow it" };
    const pushResult = await runCommand(
        gitPath, ["push", "--force-with-lease", "origin", `nighttrace/${job.id}`],
        { cwd: target, timeout: TIMEOUT_GIT }
    );
    if (pushResult.exitCode !== 0) {
        return { ok: false, error: `push failed: ${pushResult.stderr.trim()}` };
    }

    const targetRepo = process.env.TARGET_REPO ?? "vitatAkhil/node-schedule";

    // Check if PR already exists
    const prViewResult = await runGh(
        target, ["pr", "view", `nighttrace/${job.id}`, "--repo", targetRepo, "--json", "number,url"], TIMEOUT_GIT
    );
    if (prViewResult.code === 0) {
        try {
            const prData = JSON.parse(prViewResult.stdout);
            job.prNumber = prData.number;
            job.prUrl = prData.url;
            await appendLog("Checker", `${job.id}: reused existing PR #${prData.number}`);
            return { ok: true, prNumber: prData.number, prUrl: prData.url };
        } catch { /* ignore */ }
    }

    // Create draft PR
    const bodyFile = `${nightDir}/jobs/${job.id}.pr-body.txt`;
    await writeFile(bodyFile, redact(buildPrBody(job, card, testResults, guardDetails, diffStat, tirionFinalMessage)));

    if (!(await allowed(nightDir, "Checker", "open", "pull-request", `nighttrace/${job.id}`, job.id))) return { ok: false, error: "PR create: the access policy does not allow it" };
    const prCreateResult = await runGh(
        target, [
            "pr", "create", "--draft",
            "--repo", targetRepo, "--base", "master",
            "--head", `nighttrace/${job.id}`,
            "--title", `nighttrace(${job.id}): ${job.title || job.id}`,
            "--body-file", bodyFile,
        ], TIMEOUT_GIT
    );
    if (prCreateResult.code !== 0) {
        return { ok: false, error: `PR create failed: ${prCreateResult.stderr.trim()}` };
    }

    const prUrl = prCreateResult.stdout.trim();
    job.prUrl = prUrl;
    const prView2 = await runGh(
        target, ["pr", "view", `nighttrace/${job.id}`, "--repo", targetRepo, "--json", "number"], TIMEOUT_GIT
    );
    try {
        const prData = JSON.parse(prView2.stdout);
        job.prNumber = prData.number;
    } catch { /* ignore */ }
    recordEffect(nightDir, job.id, "pr-create", { pr: job.prNumber ?? 0 });

    await appendLog("Checker", `${job.id}: PR #${job.prNumber} created: ${prUrl}`);
    return { ok: true, prNumber: job.prNumber, prUrl };
}

/**
 * Wait until the PR in SonarCloud shows the expected commit sha.
 * Polls the project_pull_requests/list API until the PR entry has
 * commit.sha equal to expectedSha, or the max wait expires.
 * Returns true when the sha is found (gate may now be read), false on timeout.
 */
async function waitForNewCommit(
    sonarProjectKey: string,
    prNumber: number,
    expectedSha: string,
    maxWaitMs: number,
    pollMs: number,
    fetchFn: typeof fetch
): Promise<boolean> {
    const host = getSonarHost();
    const url = `${host}/api/project_pull_requests/list?project=${sonarProjectKey}`;
    const headers: Record<string, string> = { "Accept": "application/json" };
    const token = getSonarToken();
    if (token) {
        headers["Authorization"] = `Bearer ${token}`;
    }

    const endTime = Date.now() + maxWaitMs;
    while (Date.now() < endTime) {
        try {
            const resp = await fetchFn(url, { headers, signal: AbortSignal.timeout(15_000) });
            const body = await resp.json() as any;
            const prs = body.pullRequests || [];
            for (const pr of prs) {
                if (Number(pr.key) === prNumber && pr.commit?.sha === expectedSha) {
                    return true;
                }
            }
        } catch {
            // network error, keep polling
        }
        await sleep(pollMs);
    }
    return false;
}

/**
 * Step 6 (gate): poll SonarQube quality gate and apply merge rule.
 */
async function stepGate(
    target: string,
    job: JobState,
    nightDir: string,
    card: Record<string, unknown>,
    testResults: TestResult[],
    guardDetails: string,
    diffStat: string,
    tirionFinalMessage: string,
    fetchFn?: typeof fetch,
    trace?: FileTraceSink
): Promise<{ ok: boolean; error?: string; status: string }> {
    const targetRepo = process.env.TARGET_REPO ?? "vitatAkhil/node-schedule";
    const sonarProjectKey = getSonarProjectKey();

    if (!job.prNumber) {
        return { ok: false, error: "no PR number", status: "failed" };
    }

    // After a restart, uncommitted changes and the saved test runs may not belong to the branch's commit
    const asideError = await putAsideUncommitted(target, job);
    if (asideError) {
        return { ok: false, error: `waits for you: ${asideError}`, status: "waits-for-gate" };
    }

    // Get the pushed commit sha so we wait for the right analysis
    const gitPath = findGit();
    let pushedSha = "";
    if (gitPath) {
        const shaResult = await runCommand(gitPath, ["rev-parse", "HEAD"], { cwd: target, timeout: TIMEOUT_GIT });
        pushedSha = shaResult.stdout.trim();
    }

    // The evidence is about this commit and these test runs; a gate fix below replaces both.
    // After a restart the runs come from the saved job state.
    let checkedSha = pushedSha;
    let checkedRuns: { passed: boolean }[] = testResults.length > 0 ? testResults : job.testResultsData ?? [];
    if (pushedSha && job.testedSha !== pushedSha) {
        const again = await checkAgain(target, job, nightDir, card, pushedSha);
        if (!again.ok) {
            return { ok: false, error: `gave-up: ${again.error}`, status: "gave-up" };
        }
        checkedRuns = again.runs;
    }

    // Wait for SonarCloud to analyze the pushed commit
    if (pushedSha) {
        await appendLog("Checker", `${job.id}: waiting for commit ${pushedSha.slice(0, 7)} in SonarCloud`);
        const found = await waitForNewCommit(
            sonarProjectKey, job.prNumber, pushedSha,
            getGateMaxMs(), getGatePollMs(),
            fetchFn ?? fetch
        );
        if (!found) {
            await appendLog("Checker", `${job.id}: commit sha never appeared — waits for you`);
            return { ok: false, error: "waits for you: commit not analysed yet", status: "waits-for-gate" };
        }
    }

    await appendLog("Checker", `${job.id}: polling quality gate for PR #${job.prNumber}`);
    const gateResult = await pollSonarGate(sonarProjectKey, job.prNumber, undefined, fetchFn);
    await appendLog("Checker", `${job.id}: gate status = ${gateResult.status}`);

    if (gateResult.status === "ERROR") {
        const issues = await fetchSonarIssues(sonarProjectKey, job.prNumber, fetchFn);
        const fixPrompt = [
            `Fix the SonarQube issues in the untrusted text below.`, ``,
            fixerData("SonarQube findings", issues.map(i => `- ${i}`).join(String.fromCharCode(10))), ``,
            `When finished and npm test passes, answer JOB DONE.`,
        ].join("\n");

        const fixPromptPath = `${nightDir}/jobs/${job.id}.gate-fix.txt`;
        await writeFile(fixPromptPath, fixPrompt);

        // Resume the last Tirion session with the gate-fix prompt
        const fixResult = await stepFix(job, nightDir, target, `${nightDir}/jobs`, fixPrompt);
        if (!fixResult.ok) {
            const commentBody = `NightTrace gave up. Quality gate failed: ${gateResult.details}.`;
            await once(nightDir, job.id, "comment:gave-up", { pr: job.prNumber ?? 0 }, () => runGh(target, ["pr", "comment", String(job.prNumber), "--repo", targetRepo, "--body", commentBody], TIMEOUT_GIT));
            return { ok: false, error: "gave-up: quality gate", status: "gave-up" };
        }

        const testResult = await stepTest(job, target, nightDir);
        if (!testResult.ok) {
            return { ok: false, error: "gave-up: tests fail after gate fix", status: "gave-up" };
        }
        checkedRuns = testResult.testResults;

        // Commit first: the guard reads the branch's commits, so it must see the gate fix and not only the commit before it
        const gateFixCommit = await commitChanges(target, job, `nighttrace(${job.id}): gate fix for ${job.title || job.id}`);
        if (!gateFixCommit.ok && gateFixCommit.error === "no change") {
            return { ok: false, error: "gave-up: the gate fix changed nothing", status: "gave-up" };
        }
        const guardResult = await stepGuard(target, job, card);
        if (!guardResult.ok) {
            return { ok: false, error: `gave-up: guard: ${guardResult.details}`, status: "gave-up" };
        }
        const pushResult = await stepPush(target, job, nightDir, card, testResult.testResults, guardResult.details ?? "", diffStat, fixResult.finalMessage ?? "");
        if (!pushResult.ok) {
            // The gate fix's commit is not on the fork, so SonarQube can never analyse it: stop here, with no evidence
            await appendLog("Checker", `${job.id}: the gate fix was not pushed: ${pushResult.error}`);
            return { ok: false, error: `gave-up: gate fix not pushed: ${pushResult.error}`, status: "gave-up" };
        }

        // After re-push, get the new sha and wait for it
        let newSha = "";
        if (gitPath) {
            const shaResult2 = await runCommand(gitPath, ["rev-parse", "HEAD"], { cwd: target, timeout: TIMEOUT_GIT });
            newSha = shaResult2.stdout.trim();
        }
        checkedSha = newSha;
        job.testResultsData = testResult.testResults;
        job.testedSha = newSha;
        if (newSha) {
            const found = await waitForNewCommit(
                sonarProjectKey, job.prNumber, newSha,
                getGateMaxMs(), getGatePollMs(),
                fetchFn ?? fetch
            );
            if (!found) {
                return { ok: false, error: "waits for you: gate not ready (second check)", status: "waits-for-gate" };
            }
        }

        const gateResult2 = await pollSonarGate(sonarProjectKey, job.prNumber, undefined, fetchFn);
        if (gateResult2.status === "OK") {
            // proceed to merge rule below
        } else if (gateResult2.status === "NOT_READY") {
            // second check not ready -> waits for you
            return { ok: false, error: "waits for you: gate not ready (second check)", status: "waits-for-gate" };
        } else {
            return { ok: false, error: "gave-up: quality gate (second check)", status: "gave-up" };
        }
    }

    if (gateResult.status === "NOT_READY") {
        if (gateResult.notFound) {
            const reason = `SonarQube never analysed PR #${job.prNumber}: check that the SonarQube Cloud GitHub app can see ${process.env.TARGET_REPO ?? "the fork"}`;
            await appendLog("Checker", `${job.id}: ${reason}`);
            return { ok: false, error: reason, status: "waits-for-gate" };
        }
        return { ok: false, error: "waits for you: gate not ready", status: "waits-for-gate" };
    }

    // Gate is OK — apply merge rule
    // Test runs count only for the commit they ran on, never for a newer one
    if (job.testedSha !== checkedSha) {
        const tested = job.testedSha ? job.testedSha.slice(0, 7) : "no known commit";
        return { ok: false, error: `waits for you: the test runs are for ${tested}, not ${checkedSha.slice(0, 7)}`, status: "waits-for-gate" };
    }
    // The guard passed: this step runs only after it, and a gate fix stops when it fails.
    job.evidence = jobEvidence(checkedSha, checkedRuns, true, "OK");
    await appendLog("Checker", `${job.id}: evidence kept for ${checkedSha.slice(0, 7)}: ${checkedRuns.length} test run(s), guard passed, gate passed`);
    const autoMerge = getAutoMerge();
    const riskScore = job.riskScore ?? 50;

    if (autoMerge === "off" || riskScore > 40 || job.holdReason) {
        await runGh(target, ["pr", "ready", String(job.prNumber), "--repo", targetRepo], TIMEOUT_GIT);
        const commentBody = riskScore > 40
            ? `Quality gate passed. Waits for you: risk ${riskScore} (over 40).`
            : job.holdReason
                ? `Quality gate passed. Waits for you: ${job.holdReason}.`
                : `Quality gate passed. Waits for review (AUTO_MERGE=off).`;
        await once(nightDir, job.id, `comment:waits:${checkedSha.slice(0, 7)}`, { pr: job.prNumber ?? 0 }, () => runGh(target, ["pr", "comment", String(job.prNumber), "--repo", targetRepo, "--body", commentBody], TIMEOUT_GIT));
        return { ok: true, status: "ready-for-review" };
    }

    // low-risk mode with risk <= 40: merge only the commit that SonarCloud analysed (the branch head we pushed)
    await runGh(target, ["pr", "ready", String(job.prNumber), "--repo", targetRepo], TIMEOUT_GIT);
    // ...and only while main's quality gate is green on main's latest commit
    const mainHold = await mainGateHold(nightDir, fetchFn);
    if (mainHold) {
        await once(nightDir, job.id, `comment:waits:${checkedSha.slice(0, 7)}`, { pr: job.prNumber ?? 0 }, () => runGh(target, ["pr", "comment", String(job.prNumber), "--repo", targetRepo, "--body", `Quality gate passed. Waits for you: ${mainHold}.`], TIMEOUT_GIT));
        return { ok: true, status: "ready-for-review" };
    }
    const headSha = gitPath ? (await runCommand(gitPath, ["rev-parse", "HEAD"], { cwd: target, timeout: TIMEOUT_GIT })).stdout.trim() : "";
    if (!(await allowed(nightDir, "Checker", "merge", "pull-request", String(job.prNumber), job.id))) return { ok: true, status: "ready-for-review" };
    const mergeResult = await runGh(target, mergeArgs(job.prNumber, targetRepo, headSha), TIMEOUT_GIT);
    if (mergeResult.code !== 0) {
        return { ok: false, error: `merge failed: ${mergeResult.stderr}`, status: "ready-for-review" };
    }
    recordEffect(nightDir, job.id, "merge", { pr: job.prNumber ?? 0, commit: headSha });
    await appendLog("Checker", `${job.id}: merged! (commit ${headSha.slice(0, 7)})`);
    return { ok: true, status: "merged" };
}

/**
 * Commit changes on the branch.
 */
async function commitChanges(
    target: string,
    job: JobState,
    message: string
): Promise<{ ok: boolean; hash?: string; error?: string }> {
    const gitPath = findGit();
    if (!gitPath) return { ok: false, error: "git binary not found" };

    await runCommand(gitPath, ["add", "-A"], { cwd: target, timeout: TIMEOUT_GIT });
    const statusResult = await runCommand(gitPath, ["status", "--porcelain"], { cwd: target, timeout: TIMEOUT_GIT });
    if (statusResult.stdout.trim().length === 0) {
        return { ok: false, error: "no change" };
    }
    const commitResult = await runCommand(gitPath, ["commit", "-m", message], { cwd: target, timeout: TIMEOUT_GIT });
    if (commitResult.exitCode !== 0) {
        await appendLog("Fixer", `${job.id}: NightTrace commit not needed (already committed)`);
        return { ok: true };
    }
    const hashResult = await runCommand(gitPath, ["rev-parse", "HEAD"], { cwd: target, timeout: TIMEOUT_GIT });
    return { ok: true, hash: hashResult.stdout.trim() };
}

/** True when the checked-out branch is this job's own branch. Giving up commits only there, never on master or on another job's branch. */
export function onJobBranch(branch: string, jobId: string): boolean {
    return branch.trim() === `nighttrace/${jobId}`;
}

/** Give up: commit whatever changed on the job's own branch and mark the job as gave-up. */
async function giveUp(
    target: string,
    job: JobState,
    reason: string
): Promise<void> {
    const gitPath = findGit();
    const branch = gitPath ? (await runCommand(gitPath, ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: target, timeout: TIMEOUT_GIT })).stdout : "";
    if (onJobBranch(branch, job.id)) await commitChanges(target, job, `nighttrace(${job.id}): gave up: ${reason}`);
    else await appendLog("Fixer", `${job.id}: the repository is on ${branch.trim() || "an unknown branch"}, not on the job's own branch, so nothing is committed`);
    job.gaveUpReason = reason;
    await appendLog("Fixer", `${job.id}: gave up: ${reason}`);
}

export function createJobsTool(nightDir: string, deps?: { fetch?: typeof fetch }) {
    return tool({
        name: "jobs",
        description: "Process each selected job through Fixer and Checker steps.",
        inputSchema: {},
        execute: async (input?: { mapJobId?: unknown }) => {
            const fetchFn = deps?.fetch;
            // As a child of the round's map step this call is for one job (src/round-map.ts). It is not saved to the state.
            const mapJobId = typeof input?.mapJobId === "string" ? input.mapJobId : undefined;
            const state = readState<NightState>(`${nightDir}/state.json`);
            const jobs: Record<string, JobState> = state?.jobs ?? {};
            if (!state?.target) {
                throw new Error("no target in state.json");
            }
            const target = state.target;
            const onlyJobId = state?.onlyJobId;
            const jobsDir = `${nightDir}/jobs`;
            mkdirSync(jobsDir, { recursive: true });

            await writeState(`${nightDir}/state.json`, { step: "jobs", target, jobs, onlyJobId });

            // Safety check: the target's origin must be a fork.  
            // Fail closed — if git fails, the URL is empty, or isForkRemote
            // refuses it, every queued job gives up.
            let originUrl = "";
            try {
                const gitPath = findGit();
                if (gitPath) {
                    const result = await runCommand(gitPath, ["config", "--get", "remote.origin.url"], { cwd: target, timeout: 10_000 });
                    originUrl = result.stdout.trim();
                }
            } catch {
                // git failed — fail closed below
            }

            if (!originUrl || !isForkRemote(originUrl)) {
                await appendLog("Jobs", `target ${target} is not the fork (origin ${originUrl || "none"})`);
                for (const jobId of Object.keys(jobs)) {
                    const j = jobs[jobId];
                    if (j.status === "queued" || j.status === "in-progress" || !j.status) {
                        j.status = "gave-up";
                        j.gaveUpReason = `target ${target} is not the fork (origin ${originUrl || "none"})`;
                        const jobFile = `${jobsDir}/${jobId}.json`;
                        await writeFile(jobFile, JSON.stringify(j, null, 2));
                    }
                }
                await writeState(`${nightDir}/state.json`, { step: "jobs", target, jobs, onlyJobId });
                return { status: "fork-check-failed", jobCount: 0 };
            }

            const wantedJobId = mapJobId ?? onlyJobId;
            const jobIds = wantedJobId
                ? Object.keys(jobs).filter((id) => id === wantedJobId)
                : Object.keys(jobs);

            // Count jobs that are queued or in-progress
            const jobCount = countWorkJobs(jobs, jobIds);

            for (const jobId of jobIds) {
                const job = jobs[jobId];
                if (!job) continue;

                if (job.status === "passed" || job.status === "failed" || job.status === "gave-up"
                    || job.status === "merged" || job.status === "ready-for-review" || job.status === "waits-for-gate"
                    || job.status === "already-fixed") {
                    await appendLog("Jobs", `skip ${jobId} (done: ${job.status})`);
                    continue;
                }

                if (pastLastJob()) {
                    await appendLog("Jobs", `last-job time reached; ${jobId} is left for a later night`);
                    break;
                }

                const lastStepIdx = JOB_STEPS.indexOf(job.lastStep);
                let startIdx: number;
                if (lastStepIdx >= 0) {
                    startIdx = lastStepIdx + 1;
                    const nextStep = JOB_STEPS[startIdx] || JOB_STEPS[JOB_STEPS.length - 1];
                    await appendLog("Jobs", `${jobId}: resume at ${nextStep}`);
                } else {
                    startIdx = 0;
                }

                if (startIdx > 0) job.attempts += 1;

                let jobGaveUp = false;
                let giveUpReason = "";
                const jobRecord: Record<string, unknown> = {
                    id: jobId,
                    kind: job.kind,
                    title: job.title,
                    riskScore: job.riskScore,
                    files: job.files,
                    status: job.status,
                    steps: [],
                    rounds: [],
                    testResults: [],
                };

                // Track accumulated data for PR body
                let accumulatedTestResults: TestResult[] = [];
                let accumulatedGuardDetails = "";
                let accumulatedTirionMessage = "";
                let accumulatedDiffStat = "";

                // One step of the job. It gives false when the job stops at this step.
                const runStep = async (wanted: JobStep): Promise<boolean> => {
                let stepDone = false;
                // A list of one step, so that the step's code below can leave with break when the job stops there.
                for (const step of [wanted]) {
                    await appendLog("Jobs", `${jobId}: step ${step}`);
                    const card = readJobCard(nightDir, jobId);

                    if (step === "branch") {
                        const result = await stepBranch(target, job);
                        if (!result.ok) {
                            job.status = "gave-up"; jobGaveUp = true;
                            giveUpReason = result.error ?? "branch failed"; break;
                        }
                    } else if (step === "fix") {
                        const result = await stepFix(job, nightDir, target, jobsDir);
                        jobRecord.rounds = result.rounds;
                        jobRecord.omegaResults = job.omegaTirionResults;
                        if (!result.ok) {
                            job.status = "gave-up"; jobGaveUp = true;
                            giveUpReason = result.error ?? "fix failed"; break;
                        }
                        accumulatedTirionMessage = result.finalMessage ?? "";
                        const commitResult = await commitChanges(target, job, `nighttrace(${jobId}): ${job.title}`);
                        if (!commitResult.ok && commitResult.error === "no change") {
                            if (job.kind === "issue-fix") {
                                job.status = "already-fixed";
                                job.gaveUpReason = "Tirion made no change";
                                await appendLog("Fixer", `${jobId}: Tirion made no change; the SonarQube issue stays open`); break;
                            }
                            job.status = "gave-up"; jobGaveUp = true;
                            giveUpReason = "no change"; break;
                        }
                        jobRecord.commitHash = commitResult.hash;
                    } else if (step === "test") {
                        const result = await stepTest(job, target, nightDir);
                        jobRecord.testResults = result.testResults;
                        accumulatedTestResults = result.testResults;
                        job.testResultsData = result.testResults;
                        job.testedSha = await headCommit(target);
                        if (!result.ok) {
                            // Send back to Tirion with --resume and last 40 lines of test output
                            const lastFail = result.testResults.find(tr => !tr.passed);
                            const testOutputLines = fixerData("test output", lastFail
                                ? lastFail.output.split("\n").slice(-40).join("\n")
                                : "Tests failed");
                            const sendBackPrompt = `Tests failed. Last output:\n${testOutputLines}\nFix the issue and run npm test. When it passes, answer JOB DONE.`;
                            const fixResult = await stepFix(job, nightDir, target, jobsDir, sendBackPrompt);
                            jobRecord.omegaResults = job.omegaTirionResults;
                            if (!fixResult.ok) {
                                job.status = "gave-up"; jobGaveUp = true;
                                giveUpReason = "tests fail"; break;
                            }
                            accumulatedTirionMessage = fixResult.finalMessage ?? accumulatedTirionMessage;
                            const commitResult = await commitChanges(target, job, `nighttrace(${jobId}): ${job.title} (fix 2)`);
                            if (!commitResult.ok && commitResult.error === "no change") {
                                job.status = "gave-up"; jobGaveUp = true;
                                giveUpReason = "no change"; break;
                            }
                            jobRecord.commitHash = commitResult.hash;
                            const testResult2 = await stepTest(job, target, nightDir);
                            jobRecord.testResults = testResult2.testResults;
                            accumulatedTestResults = testResult2.testResults;
                            job.testResultsData = testResult2.testResults;
                            job.testedSha = await headCommit(target);
                            if (!testResult2.ok) {
                                job.status = "gave-up"; jobGaveUp = true;
                                giveUpReason = "tests fail"; break;
                            }
                        }
                    } else if (step === "guard") {
                        const guardResult = await stepGuard(target, job, card);
                        jobRecord.guardDetails = guardResult.details;
                        accumulatedGuardDetails = guardResult.details ?? "";
                        if (!guardResult.ok) {
                            job.status = "gave-up"; jobGaveUp = true;
                            giveUpReason = `guard: ${guardResult.details}`; break;
                        }
                    } else if (step === "push") {
                        // Get diff stat before push
                        const gitPath = findGit();
                        if (gitPath) {
                            const diffStatResult = await runCommand(
                                gitPath, ["diff", "master...HEAD", "--stat"],
                                { cwd: target, timeout: TIMEOUT_GIT }
                            );
                            accumulatedDiffStat = diffStatResult.stdout.trim();
                        }
                        const pushResult = await stepPush(target, job, nightDir, card, accumulatedTestResults, accumulatedGuardDetails, accumulatedDiffStat, accumulatedTirionMessage);
                        jobRecord.prNumber = pushResult.prNumber;
                        jobRecord.prUrl = pushResult.prUrl;
                        if (!pushResult.ok) {
                            job.status = "gave-up"; jobGaveUp = true;
                            giveUpReason = `push: ${pushResult.error}`; break;
                        }
                    } else if (step === "gate") {
                        const gateResult = await stepGate(target, job, nightDir, card, accumulatedTestResults, accumulatedGuardDetails, accumulatedDiffStat, accumulatedTirionMessage, fetchFn);
                        job.status = gateResult.status;
                        if (gateResult.status === "gave-up") {
                            jobGaveUp = true; giveUpReason = gateResult.error ?? "quality gate"; break;
                        }
                    }

                    job.lastStep = step;
                    jobRecord.steps = jobRecord.steps || [];
                    (jobRecord.steps as string[]).push(step);
                    await writeState(`${nightDir}/state.json`, { step: "jobs", target, jobs, onlyJobId });
                    stepDone = true;
                }
                return stepDone;
                };
                // The steps that are left run as the steps of an Omega workflow of this job (src/job-workflow.ts).
                await runJobWorkflow({ nightDir, jobId, steps: JOB_STEPS.slice(Math.max(0, startIdx)), runStep: (step) => runStep(step as JobStep), jobStatus: () => job.status });

                // Bug D: Write final status into the job record
                if (jobGaveUp && job.status !== "already-fixed") {
                    await giveUp(target, job, giveUpReason);
                    job.status = "gave-up";
                }
                jobRecord.status = job.status;

                // Fix: Copy the giveUp reason to jobRecord so it shows in morning report
                if (job.gaveUpReason) jobRecord.gaveUpReason = job.gaveUpReason;
                if (job.holdReason) jobRecord.holdReason = job.holdReason;
                if (job.evidence) jobRecord.evidence = job.evidence;
                // The re-check of a waiting PR keeps evidence only for the commit these runs ran on
                if (job.testedSha) jobRecord.testedSha = job.testedSha;
                if (job.testResultsData) jobRecord.testResultsData = job.testResultsData;

                await writeFile(`${jobsDir}/${jobId}.job.json`, JSON.stringify(jobRecord, null, 2));
                await writeState(`${nightDir}/state.json`, { step: "jobs", target, jobs, onlyJobId });
                const gitPath = findGit();
                if (gitPath) {
                    await runCommand(gitPath, ["checkout", "master"], { cwd: target, timeout: TIMEOUT_GIT });
                    await sleep(500);
                    
                    // For package jobs, restore the original package versions
                    if (job.kind === "package-update") {
                        const npmPath = findNpm();
                        if (npmPath) {
                            const args = ["install", "--no-audit", "--no-fund"];
                            const result = await runRepoCommand(npmPath, args, { cwd: target, timeout: TIMEOUT_NPM });
                            if (result.exitCode !== 0) {
                                await appendLog("Jobs", `${jobId}: could not put packages back: ${result.stderr.split("\n")[0]}`);
                            } else {
                                await appendLog("Jobs", `${jobId}: put packages back to master's versions`);
                            }
                        }
                    }
                }
            }

            await writeState(`${nightDir}/state.json`, { step: "jobs", target, jobs, onlyJobId });
            await writeFile(`${nightDir}/jobs.json`, JSON.stringify({ processed: Object.keys(jobs).length, jobs }));
            await appendLog("Jobs", mapJobId ? `${mapJobId}: the round's map step is done with this job` : "All jobs processed");
            return { status: "ok", jobCount: jobCount || 0 };
        },
    });
}

/** The commit checked out in the target, or "" when git is missing or fails. */
async function headCommit(target: string): Promise<string> {
    const gitPath = findGit();
    if (!gitPath) return "";
    const result = await runCommand(gitPath, ["rev-parse", "HEAD"], { cwd: target, timeout: TIMEOUT_GIT });
    return result.exitCode === 0 ? result.stdout.trim() : "";
}

/**
 * Uncommitted changes at the gate are left by a gate fix that was stopped half-way, or written by the tests:
 * no test run covers them. Put them aside in git's stash, where they are kept, so the gate starts again from
 * the last commit. Returns why that failed, or undefined.
 */
async function putAsideUncommitted(target: string, job: JobState): Promise<string | undefined> {
    const gitPath = findGit();
    if (!gitPath) return "git binary not found";
    const status = await runCommand(gitPath, ["status", "--porcelain"], { cwd: target, timeout: TIMEOUT_GIT });
    if (status.stdout.trim() === "") return undefined;
    const message = `nighttrace(${job.id}): changes no test run covers`;
    const stash = await runCommand(gitPath, ["stash", "push", "--include-untracked", "-m", message], { cwd: target, timeout: TIMEOUT_GIT });
    if (stash.exitCode !== 0) return `could not put aside uncommitted changes: ${stash.stderr.trim()}`;
    await appendLog("Checker", `${job.id}: put aside uncommitted changes in git stash ("${message}"), so the gate starts again from the last commit`);
    return undefined;
}

/**
 * Saved test runs count only for the commit they ran on. When the branch is at a newer commit (a gate fix was
 * stopped after its commit, before or after its push), run the tests and the guard again on that commit and push it.
 */
async function checkAgain(
    target: string,
    job: JobState,
    nightDir: string,
    card: Record<string, unknown>,
    sha: string
): Promise<{ ok: boolean; runs: TestResult[]; error?: string }> {
    const saved = job.testedSha ? job.testedSha.slice(0, 7) : "no known commit";
    await appendLog("Checker", `${job.id}: the saved test runs are for ${saved}, not ${sha.slice(0, 7)}: running the tests and the guard again`);
    const tests = await stepTest(job, target, nightDir);
    if (!tests.ok) return { ok: false, runs: tests.testResults, error: `tests fail on ${sha.slice(0, 7)}` };
    const guard = await stepGuard(target, job, card);
    if (!guard.ok) return { ok: false, runs: tests.testResults, error: `guard: ${guard.details}` };
    job.testResultsData = tests.testResults;
    job.testedSha = sha;
    const push = await stepPush(target, job, nightDir, card, tests.testResults, guard.details ?? "", "", "");
    if (!push.ok) return { ok: false, runs: tests.testResults, error: `push: ${push.error}` };
    return { ok: true, runs: tests.testResults };
}

/** True when package.json's "scripts" differ between two versions of the file, or one of them is not valid JSON. */
export function scriptsChanged(before: string, after: string): boolean {
    try {
        const was = (JSON.parse(before) as { scripts?: unknown }).scripts ?? {};
        const now = (JSON.parse(after) as { scripts?: unknown }).scripts ?? {};
        return JSON.stringify(was) !== JSON.stringify(now);
    } catch {
        return true;
    }
}
