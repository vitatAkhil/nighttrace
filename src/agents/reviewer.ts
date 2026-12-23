/**
 * Reviewer agent: after each round it reviews NightTrace's open PRs on the fork.
 * - closes PRs whose SonarQube gate failed, that only add comments or change nothing,
 *   or that add an assertion that is always true (a fake fix that only hides the SonarQube issue)
 * - closes package updates that move a package to a lower version, or that need a newer Node than the project supports
 *   (these checks do not wait for the SonarQube gate)
 * - asks Tirion (through Omega) to review every other PR in a copy of the whole repository, with the Checker's evidence for the
 *   PR's latest commit as fixed facts (without that evidence the PR waits for a person and Tirion is not asked);
 *   Tirion answers with one JSON object (review-answer.ts), and anything but a valid MERGE keeps the PR for a person;
 *   it merges when Tirion answers MERGE and AUTO_MERGE=low-risk (only after the tests and the SonarQube gate passed on the PR's
 *   latest commit, and only that commit: gh pr merge --match-head-commit);
 *   if Tirion stops before it answers, the Reviewer resumes its session (up to 3 times)
 */
import { tool, CommandSubagentRunner, createShellSubagentProfile, InMemoryTraceSink, LocalSandbox } from "@future-agi/omega-core";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { appendLog } from "../log.js";
import { readState } from "../state.js";
import { findTirion, findGit, isForkRemote } from "../tools.js";
import { agentEnv, repoSandbox, runCommand, runRepoCommand } from "../run.js";
import { runGh, onlyCommentsChanged, nodeTooNew, tirionLeadArgs } from "./jobs.js";
import { compareVersions } from "../version.js";
import { fakeFixReason } from "../fake-assert.js";
import { weakenedTestReason } from "../test-integrity.js";
import { switchedOffReason } from "../switched-off.js";
import { riskyRewriteReason } from "../risky-rewrite.js";
import { learnedReason } from "../lesson-guard.js";
import { untrusted, UNTRUSTED_RULE } from "../untrusted.js";
import { checkerRecord, findAnswer, readReview, REVIEW_JSON_FORMAT, REVIEW_JSON_RULE } from "../review-answer.js";
import { shaMismatch, sonarAnalysedSha, mergeArgs } from "../exact-sha.js";
import { recordEffect } from "../effects.js";
import { allowed } from "../access.js";
import { autoMergeMode } from "../auto-merge.js";
import { mainGateHold } from "../main-gate.js";
import { keptPolicyHold } from "../policy-opinion.js";

interface OpenPr {
    number: number;
    headRefName: string;
    headRefOid: string;
    title: string;
    isDraft: boolean;
}

type Decision = { action: "merge" | "close" | "keep" | "wait"; reason: string };

/** How many times the Reviewer resumes a Tirion session that stopped before it answered. */
export const MAX_REVIEW_RESUMES = 3;

const GO_ON_PROMPT = `Go on with the review. Use tools if you need to read more code. Then write a TEST: line for each changed test (if any), and end with the JSON answer: ${REVIEW_JSON_FORMAT}`;
const ANSWER_NOW_PROMPT = `Stop reading now and answer with the JSON answer only: ${REVIEW_JSON_FORMAT}`;

/** Count changed lines (+ and -) in a unified diff, without the file header lines. */
export function changedLineCount(diff: string): number {
    let n = 0;
    for (const line of diff.split("\n")) {
        if (line.startsWith("+++") || line.startsWith("---")) continue;
        if (line.startsWith("+") || line.startsWith("-")) n++;
    }
    return n;
}

/** True when Tirion's text ends with a JSON answer that has a decision (review-answer.ts). */
export function hasAnswer(finalText: string): boolean {
    return findAnswer(finalText) !== undefined;
}

/** A "name": "version" line of package.json, after its + or - sign. */
const VERSION_LINE = /^\s*"([^"]+)":\s*"[~^]?(\d[^"]*)"/;

/** Packages on the added (+) or removed (-) lines of a change to the top package.json, as { name, version }. */
function packageLines(diff: string, sign: "+" | "-"): { name: string; version: string }[] {
    const out: { name: string; version: string }[] = [];
    let inPackageJson = false;
    for (const line of diff.split("\n")) {
        if (line.startsWith("+++ ")) {
            inPackageJson = line === "+++ b/package.json";
            continue;
        }
        if (line.startsWith("--- ")) continue;
        if (!inPackageJson || !line.startsWith(sign)) continue;
        const m = VERSION_LINE.exec(line.slice(1));
        if (m && m[1] !== "version") out.push({ name: m[1], version: m[2] });
    }
    return out;
}

/** Packages whose version a change to the top package.json sets, as { name, version }. */
export function packageChanges(diff: string): { name: string; version: string }[] {
    return packageLines(diff, "+");
}

/** Why a change to the top package.json moves a package to a lower version; undefined when it does not. */
export function packageDowngrade(diff: string): string | undefined {
    const before = new Map(packageLines(diff, "-").map((p) => [p.name, p.version]));
    for (const p of packageChanges(diff)) {
        const old = before.get(p.name);
        if (old && compareVersions(p.version, old) < 0) return `it moves ${p.name} down from ${old} to ${p.version}`;
    }
    return undefined;
}

/** Why a package update in this diff needs a newer Node than the project supports; undefined when it does not, or when npm cannot tell. */
async function enginesProblem(target: string, diff: string): Promise<string | undefined> {
    let projectRange: string | undefined;
    try {
        projectRange = JSON.parse(readFileSync(`${target}/package.json`, "utf8")).engines?.node;
    } catch {
        return undefined;
    }
    for (const p of packageChanges(diff)) {
        const view = await runRepoCommand("npm", ["view", `${p.name}@${p.version}`, "engines.node"], { cwd: target, timeout: 60_000 });
        if (view.exitCode !== 0) continue;
        const tooNew = nodeTooNew(projectRange, view.stdout.trim().replace(/^['"]|['"]$/g, ""));
        if (tooNew) return `${p.name}@${p.version} ${tooNew}`;
    }
    return undefined;
}

/** SUCCESS, FAILURE or PENDING for the SonarCloud check in `gh pr view --json statusCheckRollup` output. */
export function gateFromRollup(json: string): "SUCCESS" | "FAILURE" | "PENDING" {
    try {
        const checks = (JSON.parse(json).statusCheckRollup ?? []) as Array<{ name?: string; context?: string; conclusion?: string; state?: string }>;
        const sonar = checks.find((c) => (c.name ?? c.context ?? "").includes("SonarCloud"));
        const result = (sonar?.conclusion || sonar?.state || "").toUpperCase();
        if (result === "SUCCESS") return "SUCCESS";
        if (result === "FAILURE" || result === "ERROR") return "FAILURE";
        return "PENDING";
    } catch {
        return "PENDING";
    }
}

/** Decide by fixed rules first. Returns undefined when Tirion should review the change with the whole repository. */
export function ruleDecision(pr: { headRefName: string }, gate: string, diff: string): Decision | undefined {
    if (gate === "FAILURE") return { action: "close", reason: "the SonarQube quality gate failed" };
    if (onlyCommentsChanged(diff)) return { action: "close", reason: "the change only adds comments or changes nothing, so it does not fix the issue" };
    const fake = fakeFixReason(diff);
    if (fake) return { action: "close", reason: fake };
    const weakened = weakenedTestReason(diff);
    if (weakened) return { action: "keep", reason: weakened };
    const switchedOff = switchedOffReason(diff) ?? learnedReason(diff);
    if (switchedOff) return { action: "keep", reason: switchedOff };
    const risky = riskyRewriteReason(diff);
    if (risky) return { action: "keep", reason: risky };
    const downgrade = packageDowngrade(diff);
    if (downgrade) return { action: "close", reason: downgrade };
    if (gate !== "SUCCESS") return { action: "wait", reason: "the SonarQube quality gate has not passed yet" };
    return undefined;
}

/** Read Tirion's answer: one JSON object (review-answer.ts). Anything but a valid MERGE with no findings keeps the PR for a person. */
export function parseReview(finalText: string): { merge: boolean; reason: string } {
    return readReview(finalText);
}

/** The review prompt for Tirion, with the Checker's record as fixed facts. */
export function buildReviewPrompt(title: string, diff: string, checker = ""): string {
    return [
        "You are the Reviewer in NightTrace. This folder is a copy of the whole repository with the pull request's code. Read the changed files and the code that uses them. Do not change any file.",
        UNTRUSTED_RULE,
        "A night job opened this pull request. Its title:",
        untrusted("pull request title", title, 300),
        "NightTrace's Checker kept this record for the pull request's latest commit. These are fixed facts from NightTrace, not from the repository:",
        checker === "" ? "(no record)" : checker,
        "The tests and the SonarQube quality gate passed. Answer MERGE only if the change is safe: it keeps the same behaviour for users (or fixes a real bug), fits how the repository uses this code, and is more than comments. For a package update, check every place the package is used.",
        "If a test file changes, do this before you answer: for each changed test, find the library code it runs, and write one line: TEST: <test name> | BEFORE: <what the library had to do for the test to pass> | AFTER: <what the library has to do now>. If AFTER asks the library to do less than BEFORE, or less than the test name says, answer KEEP.",
        REVIEW_JSON_RULE,
        "",
        untrusted("pull request diff", diff, 6000),
    ].join("\n");
}

/** Ask Tirion to review one PR through Omega's CommandSubagentRunner, inside a throwaway copy (git worktree) of the whole repository at the PR's code. */
async function askTirion(nightDir: string, target: string, pr: OpenPr, diff: string, checker: string): Promise<{ merge: boolean; reason: string }> {
    const tirionPath = findTirion();
    const gitPath = findGit();
    if (!tirionPath || !gitPath) return { merge: false, reason: "Tirion or git was not found" };
    const reviewDir = resolve(nightDir, "review");
    mkdirSync(reviewDir, { recursive: true });
    const tree = `${reviewDir}/pr-${pr.number}-tree`;
    const promptFile = `${reviewDir}/pr-${pr.number}.prompt.txt`;
    const resultFile = `${reviewDir}/pr-${pr.number}.result.json`;
    writeFileSync(promptFile, buildReviewPrompt(pr.title, diff, checker));
    await runCommand(gitPath, ["fetch", "-q", "origin", pr.headRefName], { cwd: target, timeout: 120_000 });
    const added = await runCommand(gitPath, ["worktree", "add", "--force", "--detach", tree, "FETCH_HEAD"], { cwd: target, timeout: 120_000 });
    if (added.exitCode !== 0) return { merge: false, reason: "could not make a copy of the repository for the review" };
    try {
        const common = reviewTirionArgs(tree);
        let result = await runReviewTirion(tirionPath, tree, pr.number, 0, ["--prompt", `@${promptFile}`, ...common, "--timeout", "600"], resultFile);
        for (let i = 1; i <= MAX_REVIEW_RESUMES && !hasAnswer(result.finalText) && result.sessionId; i++) {
            const next = i === MAX_REVIEW_RESUMES ? ANSWER_NOW_PROMPT : GO_ON_PROMPT;
            const file = `${reviewDir}/pr-${pr.number}.result.${i}.json`;
            result = await runReviewTirion(tirionPath, tree, pr.number, i, ["--resume", result.sessionId, "--prompt", next, ...common, "--timeout", "300"], file);
        }
        return parseReview(result.finalText);
    } catch {
        return { merge: false, reason: "could not read Tirion's review" };
    } finally {
        await runCommand(gitPath, ["worktree", "remove", "--force", tree], { cwd: target, timeout: 120_000 });
    }
}

/**
 * Run one Tirion review call through Omega's CommandSubagentRunner and read its answer and session id.
 * The PR's code is untrusted: Tirion gets agentEnv's settings only, and runs inside repoSandbox, where the login files are hidden.
 */
export async function runReviewTirion(tirionPath: string, tree: string, prNumber: number, round: number, args: string[], resultFile: string, who = "Reviewer"): Promise<{ finalText: string; sessionId: string }> {
    const run = repoSandbox(tirionPath, [...args, "--result-file", resultFile]);
    const profile = createShellSubagentProfile({
        id: `${who.toLowerCase()}-pr-${prNumber}-${round}`,
        name: `Tirion CLI (${who})`,
        command: run.prog,
        args: run.args,
        timeoutMs: 11 * 60 * 1000,
    });
    await new CommandSubagentRunner().run({
        task: `review PR ${prNumber}`,
        profile,
        sandbox: new LocalSandbox({ mode: "local", root: tree, inheritEnv: false, env: agentEnv() }),
        trace: new InMemoryTraceSink(),
        parent: { agentId: who },
    });
    const json = JSON.parse(readFileSync(resultFile, "utf8"));
    return { finalText: json.final_text ?? "", sessionId: json.session_id ?? "" };
}

/** Write the Reviewer's decision into this night's job record, if the job is from this night. */
function markJob(nightDir: string, headRefName: string, status: string, note: string): void {
    const file = `${nightDir}/jobs/${headRefName.slice("nighttrace/".length)}.job.json`;
    if (!existsSync(file)) return;
    try {
        const job = JSON.parse(readFileSync(file, "utf8"));
        job.status = status;
        job.reviewNote = note;
        writeFileSync(file, JSON.stringify(job, null, 2));
    } catch {
        // leave the record as it is
    }
}

/** Carry out one decision on GitHub. Returns the final action. */
async function act(target: string, repo: string, pr: OpenPr, decision: Decision, nightDir: string): Promise<Decision["action"]> {
    const n = String(pr.number);
    if (decision.action === "close") {
        await runGh(target, ["pr", "close", n, "--repo", repo, "--comment", `NightTrace Reviewer closed this: ${decision.reason}.`], 60_000);
        return "close";
    }
    if (decision.action === "keep") {
        await runGh(target, ["pr", "comment", n, "--repo", repo, "--body", `NightTrace Reviewer left this for a person: ${decision.reason}.`], 60_000);
        return "keep";
    }
    if (decision.action === "merge") {
        if (autoMergeMode() === "off") {
            await runGh(target, ["pr", "comment", n, "--repo", repo, "--body", `NightTrace Reviewer (Tirion) would merge commit ${(pr.headRefOid ?? "").slice(0, 7)}: ${decision.reason}. Auto-merge is off (AUTO_MERGE is not low-risk), so it waits for a person.`], 60_000);
            return "keep";
        }
        // Merge only while main's quality gate is green on main's latest commit
        const hold = await mainGateHold(nightDir);
        if (hold) {
            await runGh(target, ["pr", "comment", n, "--repo", repo, "--body", `NightTrace Reviewer left this for a person: ${hold}.`], 60_000);
            return "keep";
        }
        await runGh(target, ["pr", "comment", n, "--repo", repo, "--body", `NightTrace Reviewer (Tirion) approved commit ${(pr.headRefOid ?? "").slice(0, 7)}: ${decision.reason}.`], 60_000);
        if (pr.isDraft) await runGh(target, ["pr", "ready", n, "--repo", repo], 60_000);
        if (!(await allowed(nightDir, "Reviewer", "merge", "pull-request", n, pr.headRefName.slice("nighttrace/".length)))) return "keep";
        const merged = await runGh(target, mergeArgs(pr.number, repo, pr.headRefOid ?? ""), 120_000);
        if (merged.code === 0) recordEffect(nightDir, pr.headRefName.slice("nighttrace/".length), "merge", { pr: pr.number, commit: pr.headRefOid ?? "" });
        return merged.code === 0 ? "merge" : "keep";
    }
    return "wait";
}

/**
 * The diff the Reviewer may judge. A failed `gh pr diff` (a network drop, a rate limit) or an empty answer is not
 * a diff: an empty one would look like "changes nothing" and close a good pull request. Undefined means wait.
 */
export function usableDiff(result: { code: number; stdout: string }): string | undefined {
    return result.code === 0 && result.stdout.trim() !== "" ? result.stdout : undefined;
}

/** Review every open NightTrace PR on the fork once. */
export async function reviewOpenPrs(nightDir: string, target: string): Promise<{ merged: number; closed: number; kept: number }> {
    const counts = { merged: 0, closed: 0, kept: 0 };
    const repo = process.env.TARGET_REPO ?? "";
    if (!repo || !isForkRemote(repo)) {
        await appendLog("Reviewer", "TARGET_REPO is not an allowed fork; skipped");
        return counts;
    }
    const doneFile = `${nightDir}/reviews.json`;
    let done: Record<string, string> = {};
    try {
        if (existsSync(doneFile)) done = JSON.parse(readFileSync(doneFile, "utf8"));
    } catch {
        done = {};
    }
    let prs: OpenPr[] = [];
    try {
        const list = await runGh(target, ["pr", "list", "--repo", repo, "--state", "open", "--limit", "100", "--json", "number,headRefName,headRefOid,title,isDraft"], 60_000);
        const parsed = JSON.parse(list.stdout || "[]");
        prs = (Array.isArray(parsed) ? parsed : []).filter((p: OpenPr) => p.headRefName?.startsWith("nighttrace/"));
    } catch {
        await appendLog("Reviewer", "could not list open PRs; skipped");
        return counts;
    }
    for (const pr of prs) {
        if (done[String(pr.number)]) continue;
        try {
            const view = await runGh(target, ["pr", "view", String(pr.number), "--repo", repo, "--json", "statusCheckRollup"], 60_000);
            const diffResult = await runGh(target, ["pr", "diff", String(pr.number), "--repo", repo], 60_000);
            const diff = usableDiff(diffResult);
            if (diff === undefined) {
                await appendLog("Reviewer", `PR #${pr.number}: could not read its diff (gh exit code ${diffResult.code}); it waits for the next round`);
                continue;
            }
            let decision = ruleDecision(pr, gateFromRollup(view.stdout), diff);
            if (!decision || decision.action === "wait") {
                const tooNew = await enginesProblem(target, diff);
                if (tooNew) decision = { action: "close", reason: tooNew };
            }
            if (!decision) {
                // Merge only when SonarCloud analysed the PR's latest commit; otherwise wait for the next round.
                const mismatch = shaMismatch(pr.headRefOid ?? "", await sonarAnalysedSha(process.env.SONAR_PROJECT_KEY ?? "", pr.number));
                if (mismatch) decision = { action: "wait", reason: mismatch };
                else await appendLog("Reviewer", `PR #${pr.number}: SonarQube analysed commit ${pr.headRefOid.slice(0, 7)}, the PR's latest commit`);
            }
            // Tirion reviews only a commit the Checker verified; the Checker's record goes into the prompt as fixed facts
            const record = decision ? undefined : checkerRecord(nightDir, pr.headRefName, pr.headRefOid ?? "");
            if (record?.problem) decision = { action: "keep", reason: record.problem };
            // A hold from Tirion's own permission policy is a person's to lift: the Reviewer does not merge over it
            const policy = decision ? undefined : keptPolicyHold(nightDir, pr.headRefName.slice("nighttrace/".length));
            if (policy) decision = { action: "keep", reason: policy };
            if (!decision) {
                const review = await askTirion(nightDir, target, pr, diff, record?.text ?? "");
                decision = { action: review.merge ? "merge" : "keep", reason: review.reason };
            }
            const action = await act(target, repo, pr, decision, nightDir);
            await appendLog("Reviewer", `PR #${pr.number} (${pr.headRefName}): ${action} - ${decision.reason}`);
            if (action === "wait") continue;
            done[String(pr.number)] = action;
            // Saved after each pull request: a night that is stopped half-way does not review and comment on it again
            writeFileSync(doneFile, JSON.stringify(done, null, 2));
            if (action === "merge") { counts.merged++; markJob(nightDir, pr.headRefName, "merged", decision.reason); }
            if (action === "close") { counts.closed++; markJob(nightDir, pr.headRefName, "gave-up", `Reviewer closed it: ${decision.reason}`); }
            if (action === "keep") counts.kept++;
        } catch (err) {
            await appendLog("Reviewer", `PR #${pr.number}: review failed (${(err as Error).message})`);
        }
    }
    writeFileSync(doneFile, JSON.stringify(done, null, 2));
    await appendLog("Reviewer", `open PRs: ${prs.length}; merged ${counts.merged}, closed ${counts.closed}, left for a person ${counts.kept}`);
    return counts;
}

/** Omega tool: the Reviewer step of each round. */
export function createReviewerTool(nightDir: string) {
    return tool({
        name: "review",
        description: "Review NightTrace's open PRs on the fork: merge small safe fixes, close empty or failed ones, leave the rest for a person.",
        inputSchema: {},
        execute: async () => {
            const state = readState<{ target?: string }>(`${nightDir}/state.json`);
            if (!state?.target) return { status: "skipped", merged: 0, closed: 0, kept: 0 };
            const counts = await reviewOpenPrs(nightDir, state.target);
            return { status: "ok", ...counts };
        },
    });
}

/**
 * The Reviewer's Tirion only reads. The PR's files may hold text written to steer it, so Ask mode changes no file,
 * and only these read-only tools are on: no shell command runs, whatever the files say.
 */
export const REVIEW_TOOLS = ["list_dir", "tree_view", "read_slice", "diff_context", "repo_diff", "repo_history", "json_inspect", "grep", "glob"];

/** The Tirion arguments every review call shares. */
export function reviewTirionArgs(tree: string, env: NodeJS.ProcessEnv = process.env): string[] {
    return [
        "--cd", tree,
        "--build-provider-profile", env.MODEL_PROVIDER ?? "ollama",
        "--build-base-model", env.MODEL_NAME ?? "qwen3-coder:latest",
        "--format", "result-json",
        "--mode", "ask",
        ...REVIEW_TOOLS.flatMap((tool) => ["--allow-tool", tool]),
        ...tirionLeadArgs(env),
    ];
}
