/**
 * Reviewer agent: after each round it reviews NightTrace's open PRs on the fork.
 * - closes PRs whose SonarQube gate failed, or that only add comments or change nothing
 * - asks Tirion (through Omega) to review every other PR in a copy of the whole repository,
 *   and merges it when Tirion answers MERGE (only after the tests and the SonarQube gate passed)
 */
import { tool, CommandSubagentRunner, createShellSubagentProfile, InMemoryTraceSink, LocalSandbox } from "@future-agi/omega-core";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { appendLog } from "../log.js";
import { readState } from "../state.js";
import { findTirion, findGit, isForkRemote } from "../tools.js";
import { runCommand } from "../run.js";
import { runGh, onlyCommentsChanged } from "./jobs.js";

interface OpenPr {
    number: number;
    headRefName: string;
    title: string;
    isDraft: boolean;
}

type Decision = { action: "merge" | "close" | "keep" | "wait"; reason: string };

/** Count changed lines (+ and -) in a unified diff, without the file header lines. */
export function changedLineCount(diff: string): number {
    let n = 0;
    for (const line of diff.split("\n")) {
        if (line.startsWith("+++") || line.startsWith("---")) continue;
        if (line.startsWith("+") || line.startsWith("-")) n++;
    }
    return n;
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
    if (gate !== "SUCCESS") return { action: "wait", reason: "the SonarQube quality gate has not passed yet" };
    if (onlyCommentsChanged(diff)) return { action: "close", reason: "the change only adds comments or changes nothing, so it does not fix the issue" };
    return undefined;
}

/** Read Tirion's answer. Only a line that starts with MERGE means merge. */
export function parseReview(finalText: string): { merge: boolean; reason: string } {
    const lines = (finalText ?? "").split("\n").map((l) => l.trim());
    const line = lines.find((l) => l.startsWith("MERGE") || l.startsWith("KEEP")) ?? "";
    const merge = line.startsWith("MERGE");
    const word = merge ? "MERGE" : "KEEP";
    const reason = line.slice(word.length).replace(/^[:\s]+/, "").trim();
    return { merge, reason: reason || "no clear answer from Tirion" };
}

/** The review prompt for Tirion. */
export function buildReviewPrompt(title: string, diff: string): string {
    return [
        "You are the Reviewer in NightTrace. This folder is a copy of the whole repository with the pull request's code. Read the changed files and the code that uses them. Do not change any file.",
        `A night job opened this pull request: ${title}`,
        "The tests and the SonarQube quality gate passed. Answer MERGE only if the change is safe: it keeps the same behaviour for users (or fixes a real bug), fits how the repository uses this code, and is more than comments. For a package update, check every place the package is used.",
        "Answer with exactly one line: MERGE: <short reason> or KEEP: <short reason>.",
        "",
        "```diff",
        diff.slice(0, 6000),
        "```",
    ].join("\n");
}

/** Ask Tirion to review one PR through Omega's CommandSubagentRunner, inside a throwaway copy (git worktree) of the whole repository at the PR's code. */
async function askTirion(nightDir: string, target: string, pr: OpenPr, diff: string): Promise<{ merge: boolean; reason: string }> {
    const tirionPath = findTirion();
    const gitPath = findGit();
    if (!tirionPath || !gitPath) return { merge: false, reason: "Tirion or git was not found" };
    const reviewDir = resolve(nightDir, "review");
    mkdirSync(reviewDir, { recursive: true });
    const tree = `${reviewDir}/pr-${pr.number}-tree`;
    const promptFile = `${reviewDir}/pr-${pr.number}.prompt.txt`;
    const resultFile = `${reviewDir}/pr-${pr.number}.result.json`;
    writeFileSync(promptFile, buildReviewPrompt(pr.title, diff));
    await runCommand(gitPath, ["fetch", "-q", "origin", pr.headRefName], { cwd: target, timeout: 120_000 });
    const added = await runCommand(gitPath, ["worktree", "add", "--force", "--detach", tree, "FETCH_HEAD"], { cwd: target, timeout: 120_000 });
    if (added.exitCode !== 0) return { merge: false, reason: "could not make a copy of the repository for the review" };
    try {
        const profile = createShellSubagentProfile({
            id: `reviewer-pr-${pr.number}`,
            name: "Tirion CLI (Reviewer)",
            command: tirionPath,
            args: [
                "--prompt", `@${promptFile}`,
                "--cd", tree,
                "--build-provider-profile", process.env.MODEL_PROVIDER ?? "ollama",
                "--build-base-model", process.env.MODEL_NAME ?? "qwen3-coder:latest",
                "--format", "result-json",
                "--result-file", resultFile,
                "--timeout", "600",
            ],
            timeoutMs: 11 * 60 * 1000,
        });
        await new CommandSubagentRunner().run({
            task: `review PR ${pr.number}`,
            profile,
            sandbox: new LocalSandbox({ mode: "local", root: tree, inheritEnv: true }),
            trace: new InMemoryTraceSink(),
            parent: { agentId: "Reviewer" },
        });
        return parseReview(JSON.parse(readFileSync(resultFile, "utf8")).final_text ?? "");
    } catch {
        return { merge: false, reason: "could not read Tirion's review" };
    } finally {
        await runCommand(gitPath, ["worktree", "remove", "--force", tree], { cwd: target, timeout: 120_000 });
    }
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
async function act(target: string, repo: string, pr: OpenPr, decision: Decision): Promise<Decision["action"]> {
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
        await runGh(target, ["pr", "comment", n, "--repo", repo, "--body", `NightTrace Reviewer (Tirion) approved: ${decision.reason}.`], 60_000);
        if (pr.isDraft) await runGh(target, ["pr", "ready", n, "--repo", repo], 60_000);
        const merged = await runGh(target, ["pr", "merge", n, "--squash", "--delete-branch", "--repo", repo], 120_000);
        return merged.code === 0 ? "merge" : "keep";
    }
    return "wait";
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
        const list = await runGh(target, ["pr", "list", "--repo", repo, "--state", "open", "--limit", "100", "--json", "number,headRefName,title,isDraft"], 60_000);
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
            const diff = (await runGh(target, ["pr", "diff", String(pr.number), "--repo", repo], 60_000)).stdout;
            let decision = ruleDecision(pr, gateFromRollup(view.stdout), diff);
            if (!decision) {
                const review = await askTirion(nightDir, target, pr, diff);
                decision = { action: review.merge ? "merge" : "keep", reason: review.reason };
            }
            const action = await act(target, repo, pr, decision);
            await appendLog("Reviewer", `PR #${pr.number} (${pr.headRefName}): ${action} - ${decision.reason}`);
            if (action === "wait") continue;
            done[String(pr.number)] = action;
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