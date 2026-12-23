# NightTrace

[![Quality Gate Status](https://sonarcloud.io/api/project_badges/measure?project=vitatAkhil_nightcrew&metric=alert_status)](https://sonarcloud.io/summary/new_code?id=vitatAkhil_nightcrew)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

**A crew of agents that fixes a real open-source repository while you sleep, and merges only what passes every check.**

**[Demo video](https://youtu.be/lhtsiyb8LvE)** · **[Night dashboard](https://vitatakhil.github.io/nighttrace/)** · [SonarQube project](https://sonarcloud.io/project/overview?id=vitatAkhil_nightcrew) · [Run files](runs)

| Night | Project | ✓ Merged | ! Waits | ✕ Given up | Longest run without a restart | Proof |
|:--|:--|--:|--:|--:|--:|:--|
| Night 7 | CyberChef | **115** ³ | 1 | 12 | 6 h 34 min | [run files](runs/night7) |
| Night 6 | mathjs | 0 ⁴ | 22 | 13 | 6 h 52 min ⁴ | [run files](runs/night6) |
| Night 3 | winston | **12** | 0 | 11 | 7 h 03 min | [run files](runs/night3) |
| Night 2 | ws | **6** | 1 | 3 | 6 h 05 min | [run files](runs/night2) |
| Night 1 | express | **13** ² | 3 | 13 | 6 h 12 min ¹ | [run files](runs/night1d) |

All pull requests are on our own forks. The model runs on our own computer, so a night costs $0.
**Not every merge was right.** After night 7 all 115 merges were checked, and 6 were wrong. Most mistakes we found became a new check: [what the nights taught us](#what-the-nights-taught-us).

Check it yourself. You need no keys and no model:

```bash
npm install && npm run build && npm run verify
```

<sub>¹ Night 1 has no watch log, so `verify` skips this check and does not call it passed. ² 8 of these 13 were opened by earlier runs on the same project. ³ 85 of these 115 are small renames of one kind, such as `parseInt` to `Number.parseInt`; 23 are package updates. ⁴ Merged nothing, because the gate on `main` was red. It found work until 23:00; after that it only looked for new jobs.</sub>

[Tour for judges](#a-2-minute-tour-for-judges) · [How it works](#how-it-works) · [Safety](#safety-why-we-let-it-merge) · [Honest limits](#honest-limits) · [Run it yourself](#run-it-yourself)

## A 2-minute tour for judges

| Judged on | Where to see it |
|---|---|
| Tirion and SonarQube | Every fix in a night is made by Tirion on a fork of a real project: [express](https://github.com/vitatAkhil/express/pulls?q=is%3Apr+head%3Anighttrace), [ws](https://github.com/vitatAkhil/ws/pulls?q=is%3Apr+head%3Anighttrace), [winston](https://github.com/vitatAkhil/winston/pulls?q=is%3Apr+head%3Anighttrace), [mathjs](https://github.com/vitatAkhil/mathjs/pulls?q=is%3Apr+head%3Anighttrace), [CyberChef](https://github.com/vitatAkhil/CyberChef/pulls?q=is%3Apr+head%3Anighttrace). Tirion also built NightTrace itself: [all of its merged pull requests](https://github.com/vitatAkhil/nighttrace/pulls?q=is%3Apr+is%3Amerged). |
| Omega | Six agents run as Omega tools, one workflow per round ([`src/night.ts`](src/night.ts)). A checkpoint, a journal and a job card are saved after every step ([`runs/night3/`](runs/night3)), and the Morning Brief counts Omega's record of the night: workflows, steps, checkpoints, tool runs and journal entries. Four SIGKILLs, four resumes at the saved step: finished jobs skipped, no pull request opened twice ([night 2](runs/night2-plug.log), [night 3](runs/night3-plug.log), [night 6](runs/night6-plug.log)). The longest stretch without a restart was 6 h 12 min in night 1, 6 h 05 min in night 2, 7 h 03 min in night 3, 6 h 52 min in night 6 and 6 h 34 min in night 7 ([Results](#results)). Beyond workflows, NightTrace uses Omega's memory store, side-effect ledger, access policy with an audit chain, evaluation runner, spend budget and subagent supervisor ([the table](#omega)). |
| Both together | No merge until SonarQube's gate passes on the exact commit that was pushed ([`src/exact-sha.ts`](src/exact-sha.ts)). A failed gate goes back to Tirion once, with the SonarQube issues. A pull request the Checker does not merge itself goes to a second Tirion, which reviews it with the Checker's evidence as fixed facts and must answer in JSON ([`src/review-answer.ts`](src/review-answer.ts)). |
| Would a team leave it running? | [Safety](#safety-why-we-let-it-merge): only forks, only code and tests (never settings, CI files or build output), merging is opt-in, tests pass 3 times, no fix may weaken a test, a pull request merges only on its own green gate (and with `NIGHT_MAIN_GATE=hold`, only while `main`'s gate is green too), the target's code and Tirion run with the logins hidden, and the Reviewer only reads. [What the nights taught us](#what-the-nights-taught-us): each mistake became a check. [Honest limits](#honest-limits). |
| Morning report | [The Morning Brief](#the-morning-brief) by email, Slack and Discord, and the full report as an issue ([night 2](https://github.com/vitatAkhil/ws/issues/8)). Every number comes from saved state, not from a model. |
| NightTrace's own code | [SonarQube Cloud](https://sonarcloud.io/summary/overall?id=vitatAkhil_nightcrew): gate passed, 0 open issues and 0 security hotspots on `main`. 541 tests, 93.99% of lines covered ([Tests and coverage](#tests-and-coverage)). |
| Check it yourself | `npm run verify` reads the published nights again with no keys: Omega's journal through Omega's own store, the 6-hour stretch, every kill and restart, and the evidence for every merge. `npm run plug-demo` kills a real night process in the middle of a fix and starts it again ([Check it yourself](#check-it-yourself)). |

## Results

Every time below comes from [`runs/night-shift.log`](runs/night-shift.log). The pull requests are on our forks of real projects, never on the upstream repositories.

| Night | Target | Ran (IST) | Longest run without a restart | Pull requests | Proof |
|---|---|---|---|---|---|
| Night 1 | [expressjs/express](https://github.com/vitatAkhil/express/pulls?q=is%3Apr+head%3Anighttrace) | 19 Dec 23:00 to 20 Dec 07:00 (last start 00:47) | 6 h 12 min | The Reviewer merged 13; we checked every one in the morning | [`runs/night1d/`](runs/night1d), [what it taught us](#what-the-nights-taught-us) |
| Night 2 | [websockets/ws](https://github.com/vitatAkhil/ws/pulls?q=is%3Apr+head%3Anighttrace) | 20 Dec 11:33 to 20:05 (last start 14:04) | 6 h 05 min | 6 merged, 1 left for a person, 3 gave up | [`runs/night2/`](runs/night2), [pull-the-plug log](runs/night2-plug.log), [morning report](https://github.com/vitatAkhil/ws/issues/8) |
| Night 3 | [winstonjs/winston](https://github.com/vitatAkhil/winston/pulls?q=is%3Apr+head%3Anighttrace) | 20 Dec 23:00 to 21 Dec 07:00 (last start 23:56) | 7 h 03 min | 12 merged, 0 left for a person, 11 gave up | [`runs/night3/`](runs/night3), [pull-the-plug log](runs/night3-plug.log), [Morning Brief](#the-morning-brief) |
| Night 6 | [josdejong/mathjs](https://github.com/vitatAkhil/mathjs/pulls?q=is%3Apr+head%3Anighttrace) | 22 Dec 21:34 to 23 Dec 05:00 (last start 22:08) | 6 h 52 min | 0 merged, 22 left for a person, 13 gave up | [`runs/night6/`](runs/night6), [pull-the-plug log](runs/night6-plug.log) |
| Night 7 | [gchq/CyberChef](https://github.com/vitatAkhil/CyberChef/pulls?q=is%3Apr+head%3Anighttrace) | 23 Dec 01:21 to 08:00 (last start 01:26) | 6 h 34 min | 115 merged, 1 left for a person, 12 gave up; 6 of the 115 were wrong | [`runs/night7/`](runs/night7), [what it taught us](#what-the-nights-taught-us) |

- **Night 2's pull-the-plug test.** At 14:03:29 a script sent SIGKILL to the night's whole process group, like a power cut. The runner started the night again at 14:04:01. It went on from its saved state, skipped the jobs it had already finished, and opened no pull request twice. See [Crash recovery](#crash-recovery-and-the-pull-the-plug-test).
- **Night 3's pull-the-plug tests hit Tirion in the middle of a fix.** At 23:38:23 and at 23:56:17 we sent SIGKILL to the night process and every program under it, Tirion included. Both times the runner started the night again 31 seconds later. It skipped the finished jobs, went on at the `fix` step of the killed job on the same branch, and opened no pull request twice.
- **No person touched a night after its last start.** Night 2 was stopped by its owner at 20:05, after 8.5 hours, so the night 3 changes could be added. Night 3's two kills were tests we ran by hand; after its last start at 23:56 it ran untouched until 07:00.
- **Night 6's pull-the-plug test ran by script.** At 22:08:18 `scripts/pull-the-plug.sh` sent SIGKILL to the night process and the 8 programs under it, while Tirion was fixing a job. The runner started the night again at 22:08:49. The job went on at its `fix` step, in the same Tirion session, and no pull request was opened twice.
- **Night 7 had no pull-the-plug test, and we restarted it once by hand.** A first try before 01:21 had a wrong setup and made no change on the fork; its lines are still in [`runs/night-shift.log`](runs/night-shift.log). At 01:26 we stopped the night to repair the setup, because Tirion's audit of its fix sessions could not run. It went on at the saved step, and nobody touched it until 08:00. It worked until 07:02. NightTrace starts no new job in the last hour, so it then waited 57 minutes for the report; the 6 h 34 min include that wait.
- **Night 6 merged nothing, and most of it was waiting.** It opened 22 pull requests and left them all for a person, because NightTrace then merged nothing while `main`'s gate was red. That rule is now a setting (`NIGHT_MAIN_GATE`), off by default. After 23:00 it found no new job, so it looked again every 30 minutes until 05:00.
- **Nights 4 and 5 also ran on our mathjs fork, and their run files are not published.** Neither ran 6 hours without a restart.
- **Before night 1** we tried NightTrace on [node-schedule](https://github.com/vitatAkhil/node-schedule/pulls?q=is%3Apr): 5 merged, 2 closed.

## Check it yourself

You do not have to trust this README. After `npm install && npm run build`, these five commands check it again. They need no keys, no model and no network.

```bash
npm run verify       # reads every night in runs/ again; add "-- --online" to also read this repository's public SonarQube gate
npm run plug-demo    # starts a real night process with a fake Tirion, sends SIGKILL in the middle of a fix, starts it again
npm run drill        # gives each guard the mistake it was written for: 17 traps, most from our nights, and 5 safe changes
npm run drill:eval   # the same 22 cases as an Omega evaluation suite: Omega's evaluation runner must pass each one
npm run mutants      # plants 11 defects in a copy of the safety checks: the tests must catch each one
```

`npm run verify` ([`src/verify.ts`](src/verify.ts)) prints one line per check and ends with exit code 1 when a check fails. For night 3 it prints:

```
PASS  night3   Omega journal              67 steps read back by Omega's store: 65 succeeded, 2 cut off by a kill, 0 failed
PASS  night3   Omega checkpoint           last checkpoint: phase finished, 3 finished nodes
PASS  night3   Omega trace                19 workflows, 99 of 101 steps finished, 116 checkpoints
PASS  night3   6 hours without a restart  longest stretch 7 h 03 min; the night's trace covers 8 h 00 min (3 start(s) in the watch log)
PASS  night3   pull the plug              2 kill(s) with exit code 137, started again after 30 s and 30 s
PASS  night3   no repeated work           24 jobs, 12 pull requests, each opened once; no job card repeats a step
PASS  night3   merge evidence             12 merged job(s), each with 3 passing test runs, the guard, a commit and the gate step
```

| Check | What it reads | It fails when |
|---|---|---|
| Omega journal | `runs/<night>/journal.jsonl`, read back with Omega's `FileOmegaDurableTaskJournalStore` from a copy | Omega's store cannot read it, or a record is not a valid journal record |
| Omega checkpoint | `runs/<night>/checkpoint.json` | the last checkpoint has no phase or no finished node |
| Omega trace | `runs/<night>/trace.json` | Omega recorded no workflow or no checkpoint |
| 6 hours without a restart | `runs/<night>-watch.log` and the trace | the longest stretch between two starts is under 6 hours |
| Pull the plug | `runs/<night>-watch.log` | a kill (exit code 137) is not followed by a new start within 2 minutes |
| No repeated work | `runs/<night>/jobs/*.job.json` | two jobs have the same pull request number, or a job did a step twice |
| Merge evidence | `runs/<night>/jobs/*.job.json` | a merged job lacks 3 passing test runs, the guard, a commit or the gate step |
| Omega proof receipts | `runs/<night>/receipts.json`, read back with Omega's `FileOmegaProofReceiptStore` from a copy (nights from 22 Dec on) | Omega's store refuses the file because a receipt was changed after it was made, or a merged job has no receipt |
| Omega job workflows | `runs/<night>/job-journal.jsonl`, read back with Omega's `FileOmegaDurableTaskJournalStore` from a copy (nights from 22 Dec on) | Omega's store cannot read it, it is empty, a record is not a valid journal record, or a step that the night's saved state says is done has no record |
| Omega job graph | `runs/<night>/job-trace.json` (Omega's trace of the job workflows) against `job-journal.jsonl` and the job cards ([`src/verify-graph.ts`](src/verify-graph.ts)) | The trace and the journal name a different number of runs or of started steps, a step is out of the job's order or left out, a retry in the trace is not on `push` or `gate` or is not in the journal, or a run ended at `merged` while the job card does not say merged |
| Omega pauses | `runs/<night>/pauses.json` and `pause-checkpoints/` | An approval's last Omega answer does not fit its state, or its checkpoint is missing, is not a waiting run, or belongs to another run |
| Omega evaluation | `runs/<night>/drill-eval.json`, the guard drill as an Omega evaluation suite ([`src/drill-eval.ts`](src/drill-eval.ts)) | The evaluation did not pass, it has another number of cases than the drill, or the file cannot be read |
| No secrets in the run files | Every file of `runs/<night>/`, read again with Omega's secret redaction ([`src/redact.ts`](src/redact.ts)) | Redaction would change a file: something that looks like a secret is in it. The check names the file, never the value |
| Run files unchanged since the seal | Every file of a sealed night, against its SHA-256 sum in `runs/<night>/SHA256SUMS` ([`src/seal.ts`](src/seal.ts)). `npm run seal -- <night>` writes the seal when a night is published | A run file was changed, removed or added after the night was sealed. The same check without NightTrace: `cd runs/<night> && sha256sum -c SHA256SUMS` |
| Tirion policy | `runs/<night>/policy/`, what Tirion's permission policy said about the files each job changed ([`src/policy-opinion.ts`](src/policy-opinion.ts)) | A record cannot be read, or its hold is not the one its answers give |
| Merge audit | `runs/<night>/merge-audit.json` and `runs/<night>/lesson-proposals/`, the Auditor's records ([`src/verify-merge-audit.ts`](src/verify-merge-audit.ts)) | A verdict is not the one the code gives for the record's own checks, a lesson proposal has no proof or its proof no longer passes when it is run again, or a pull request that undoes a merge was opened and no audit asks for it |
| Tirion audits | `runs/<night>/audits/`, Tirion's own audit of every fix session ([`src/session-audit.ts`](src/session-audit.ts)) | An audit cannot be read or names no session |
| Tirion doctor | `runs/<night>/tirion-doctor.json`, what `tirion doctor` said before the night ([`src/tirion-doctor.ts`](src/tirion-doctor.ts)) | The report cannot be read, a check the night depends on failed, or the shell sandbox was not fully ok |
| Omega subagents | `runs/<night>/fix-sessions.json`, the Tirion rounds that ran under Omega's subagent supervisor ([`src/fix-sessions.ts`](src/fix-sessions.ts)) | The list cannot be read, or a round has no job, number or status |
| Omega spend | `runs/<night>/spend.json`, the tokens every job used, counted with Omega's spend budget ([`src/spend.ts`](src/spend.ts)) | The numbers do not add up, a job over the budget is not marked as stopped, or the file cannot be read |
| Omega audit | `runs/<night>/audit.json`, Omega's audit log of the access policy's decisions ([`src/verify-audit.ts`](src/verify-audit.ts)) | The hash chain is broken (an entry was changed or removed), an allowed action is not in the policy, or a job that is merged on its card has no allowed merge in the log |
| Omega effects | `runs/<night>/effects.sqlite`, Omega's side-effect ledger, against the job cards ([`src/verify-effects.ts`](src/verify-effects.ts)) | The ledger cannot be read, an outside action is there twice, or a job that is merged on its card has no merge in the ledger |

The two steps Omega's journal shows as cut off in night 3 are the two SIGKILLs: the kill came before Omega could record the step's end, and the next start went on from the checkpoint. A check is skipped, not passed, when the night has no file for it: night 1 has no watch log, so `verify` does not claim its 6 hours. [`test/verify.test.ts`](test/verify.test.ts) runs the same checks on the published nights in every test run, so this README cannot drift away from the evidence.

## How it works

NightTrace is built with the three Night Shift tools: **Tirion** fixes and reviews the code, **Omega** runs the agents and saves their progress, and **SonarQube Cloud** finds the issues and gates every merge. The model is a local one (qwen3-coder on Ollama).

### The crew and its three tools

Six agents work one after the other, and the Auditor rechecks old merges. The Auditor also asks Tirion and SonarQube. That is left out of the picture to keep it easy to read.

```mermaid
flowchart TB
    subgraph OMEGA["OMEGA runs the crew and saves every step"]
        direction LR
        S["Scout<br/>finds work"] --> L["Lead<br/>picks up to 6 jobs"]
        L --> F["Fixer<br/>makes one fix"]
        F --> C["Checker<br/>tests, guard,<br/>pull request, gate"]
        C --> R["Reviewer<br/>merges, closes<br/>or leaves it"]
        R --> A["Auditor<br/>rechecks old merges"]
        A --> P["Reporter<br/>morning report"]
    end
    T["TIRION<br/>writes and reads code<br/>with a local model"]
    Q["SONARQUBE CLOUD<br/>finds issues<br/>and gates each commit"]
    G["Your fork on GitHub"]
    H["You, in the morning"]
    F <--> T
    R <--> T
    Q --> S
    C <--> Q
    C --> G
    R --> G
    P --> H
```

| Agent | What it does |
|---|---|
| **Scout** | Runs the fork's tests three times (10 minutes a run at most), reads its open SonarQube issues and runs `npm outdated`. When `main`'s quality gate fails on new duplicated lines, the files that have them (at most 3) become jobs too ([`src/gate-jobs.ts`](src/gate-jobs.ts)). |
| **Lead** | Picks at most 6 jobs per round: one job per rule per file, only in code and tests it may change ([`src/scope.ts`](src/scope.ts)). It skips jobs that are finished, that already have a pull request, or that only a person can judge (hard-coded IPs, `http` URLs in tests, weak hashes, "add an assertion" issues, and `isNaN` to `Number.isNaN` changes, which can change results for values that are not numbers). Those go to the "Needs a person" list. |
| **Fixer** | Runs Tirion headless in the fork, with a prompt for one job. If Tirion stops before it says `JOB DONE`, the Fixer resumes the same Tirion session. |
| **Checker** | Runs the tests 3 times, then the guard (see [Safety](#safety-why-we-let-it-merge)). It pushes a branch, opens a pull request, waits until SonarCloud has analysed that exact commit, and reads the quality gate. If the gate fails, Tirion gets the SonarQube issues and one more try. |
| **Reviewer** | After each round it looks at every open NightTrace pull request again. It needs the Checker's evidence for the pull request's latest commit (3 passing test runs, the guard and the gate); without it the pull request waits for a person. Then Tirion reads the whole repository at that commit, in a separate git worktree, with the Checker's record as fixed facts. For each changed test it must write what the test checked before and after. It answers with one JSON object: `MERGE` or `KEEP`, a reason, and the file and line of each problem. Anything but a valid `MERGE` leaves the pull request for a person. The reason is written on the pull request. |
| **Reporter** | Writes the morning report (Markdown and HTML) from the saved job state, not from a model, and opens it as an issue on the fork. The HTML page has the look and the headline of [the site](#the-site-a-night-on-one-screen). It also writes the [Morning Brief](#the-morning-brief) and sends it by email, Slack and Discord. |

### How one job flows

A job ends in one of three ways: merged, waits, or given up. (When Tirion changes nothing, the job is listed as "No change made".) The Reviewer looks at the open pull requests again after each round.

```mermaid
flowchart TB
    J["One job"] --> FIX["Tirion makes the fix"]
    FIX --> TEST{"Tests pass<br/>3 times?"}
    TEST -->|"no, also after<br/>one more try"| X["Given up"]
    TEST -->|"yes"| GUARD{"Guard: only allowed files,<br/>no weaker tests?"}
    GUARD -->|"no"| X
    GUARD -->|"yes"| PR["Open a pull request"]
    PR --> GATE{"SonarQube gate<br/>on this exact commit?"}
    GATE -->|"failed: one more try"| AGAIN["Tirion fixes it.<br/>Tests and guard run again"]
    AGAIN -->|"tests or guard fail"| X
    AGAIN --> GATE2{"Gate passed<br/>this time?"}
    GATE2 -->|"no"| X
    GATE2 -->|"no result yet"| W["Waits"]
    GATE -->|"no result yet"| W
    GATE -->|"passed"| RISK{"Merging is on<br/>and low risk?"}
    GATE2 -->|"passed"| RISK
    RISK -->|"yes"| M["Merged"]
    RISK -->|"no"| REV["Reviewer reads it<br/>with a second Tirion"]
    REV -->|"safe, and merging is on"| M
    REV -->|"not sure"| W
    REV -->|"a code check finds it bad"| X
```

With `NIGHT_MAIN_GATE=hold`, a merge also needs a green gate on `main`.

The six agents run as five Omega tools: the Fixer and the Checker are the two halves of the Jobs tool.

**The judge is never the builder.** The Fixer's Tirion session writes a change and decides nothing about it. The tests, the guard and SonarQube's gate decide, and none of them is a model. The Reviewer then reads the pull request in a Tirion session of its own, in its own copy of the repository, with nothing from the Fixer's conversation.

When no safe work is left, the night waits and checks SonarQube again every 30 minutes until the last-job time, one hour before the stop time. A job that an earlier night on the same repository gave up on for a lasting reason (the package needs a newer Node, the tests fail, the guard stopped it) is left out, so a night does not pay for the same dead end twice ([`src/remembered.ts`](src/remembered.ts)). The give-ups are kept in Omega's memory store (`FileMemoryStore`, `runs/memory.json`, [`src/memory.ts`](src/memory.ts)): the Lead writes each one there once and asks the memory, so what a night learned outlasts its folder. The job comes back when its title changes, for example with a newer package version.

## How we use the Night Shift tools

### Omega

| Omega API | Where | What for |
|---|---|---|
| `defineWorkflow`, `inputStep`, `toolStep`, `outputStep` | [`src/night.ts`](src/night.ts) | One workflow per round: scout, lead, queue, jobs (a `mapStep`, one child workflow per job), review, receipts, approvals. One for the last receipts, the approvals and the report. And one workflow per job, with a step for each of branch, fix, test, guard, push and gate ([`src/job-workflow.ts`](src/job-workflow.ts)). Each agent is an Omega `tool`. |
| `AgentWorkflowRunner` with `OmegaRuntime`, `ProviderRegistry`, `ToolRegistry` | [`src/night.ts`](src/night.ts) | Runs each round. A checkpoint is saved on every `workflow.checkpointed` event ([`src/checkpoint.ts`](src/checkpoint.ts)), and `runner.resume` goes on from it after a kill. |
| `FileOmegaDurableTaskJournalStore` | [`src/night.ts`](src/night.ts) | The durable journal of the night: `runs/<night>/journal.jsonl`. |
| `FileTraceSink`, `InMemoryTraceSink` | [`src/night.ts`](src/night.ts), [`src/agents/reviewer.ts`](src/agents/reviewer.ts) | The trace of every step: `runs/<night>/trace.json`. |
| `CommandSubagentRunner`, `createShellSubagentProfile`, `LocalSandbox` | [`src/agents/reviewer.ts`](src/agents/reviewer.ts), [`src/fix-sessions.ts`](src/fix-sessions.ts), [`src/agents/jobs.ts`](src/agents/jobs.ts) | Tirion runs as an Omega sub-agent, inside a sandbox rooted at the fork or at the review worktree. The Fixer's rounds run under Omega's supervisor (last row). |
| `FileOmegaDurableTaskJournalStore.list`, `isOmegaDurableTaskJournalRecord` | [`src/verify.ts`](src/verify.ts) | `npm run verify` reads each night's journal back through Omega's own store and counts the steps that succeeded and the steps a kill cut off. |
| `createOmegaEvidenceProofReceipt`, `FileOmegaProofReceiptStore` | [`src/receipts.ts`](src/receipts.ts), [`src/verify.ts`](src/verify.ts) | One proof receipt for every job that reached an end: `runs/<night>/receipts.json`. `npm run verify` reads them back through the same store. |
| `FileMemoryStore` | [`src/memory.ts`](src/memory.ts) | The Lead's memory across nights: every job a night gave up on for a lasting reason is an episodic record in Omega's memory store, `runs/memory.json`. The next night on the same repository recalls them and leaves those jobs out. |
| `createSqliteSideEffectLedger` | [`src/effects.ts`](src/effects.ts), [`src/verify-effects.ts`](src/verify-effects.ts) | Every outside action (a pull request opened, a comment, a merge) is written once to Omega's side-effect ledger, `runs/<night>/effects.sqlite`. A comment is claimed before it is made, so a restart after a kill does not make it twice. |
| `authorizeOmegaOperation`, `FileOmegaAuditLogStore`, `verifyOmegaAuditLogChain` | [`src/access.ts`](src/access.ts), [`src/verify-audit.ts`](src/verify-audit.ts) | Who may do what: an access policy that denies everything it does not grant. The Fixer may only change a job branch; the Checker pushes, opens and merges; the Reviewer merges. Every decision is an entry in Omega's audit log with a hash chain, `runs/<night>/audit.json`. |
| `WorkflowEvalRunner` | [`src/drill-eval.ts`](src/drill-eval.ts) | The guard drill as an Omega evaluation suite: 22 cases, each run through a small Omega workflow and judged by Omega (`workflow.status`, `workflow.node.completed`). A failed evaluation stops the night before it starts. |
| `accrueSpend`, `evaluateSpendBudget` | [`src/spend.ts`](src/spend.ts) | A token budget for each job. Tirion reports the tokens of every round, Omega adds them up and says when a job is over its budget: `runs/<night>/spend.json`. |
| `redactSecretsInText` | [`src/redact.ts`](src/redact.ts) | Omega's secret redaction on everything NightTrace writes or sends: the night log, pull request texts and comments, the morning report and the Morning Brief. NightTrace adds the values of the night's own secrets and three shapes Omega's rules do not have (a SonarQube token, a Slack webhook address, an npm token). |
| `SubagentSupervisor`, `FileSubagentSessionStore` | [`src/fix-sessions.ts`](src/fix-sessions.ts) | Every Tirion round of the Fixer is a supervised session with a record. After a kill, `sweepStaleSessions` finds the round that was cut off, and the job carries on in the same Tirion session. |

**Every job is its own Omega workflow.** The Jobs tool does not run a job's steps itself. It hands the steps that are left to [`src/job-workflow.ts`](src/job-workflow.ts), which builds one Omega workflow for the job with one step for each of branch, fix, test, guard, push and gate, and runs it with Omega's `AgentWorkflowRunner` and a durable journal (`runs/<night>/job-journal.jsonl`). So Omega's journal holds one record for every step of every job: `succeeded` for a finished step, and `failed` for the step where a job was given up, with no record for the steps after it. A start after a kill hands over only the steps that are left, as a new run in the same journal. The job never depends on the workflow: an error inside a step comes out again unchanged, and if Omega ends early the steps that did not run are run directly and the night log says so.

**The jobs of a round are children of the round's workflow** ([`src/round-map.ts`](src/round-map.ts)). A small `queue` step lists the jobs that have work, and an Omega `mapStep` runs one child workflow per job, one at a time. Omega keeps a checkpoint for every child (`FileWorkflowChildCheckpointStore`). After a kill, `runner.resume()` goes on from the round's checkpoint and runs only the children that did not finish. Each start of the night writes its journal records under its own epoch: Omega refuses to run a step again whose record says started, because it cannot know how far the step got, and NightTrace does know, from the step each job saves. A test kills a real process in the middle of the second job and checks that the resume runs the second and third job and not the first ([`test/round-map.test.ts`](test/round-map.test.ts)). If Omega cannot resume a round, the round runs once more with one jobs step, and the night log says so.

**The job workflow is a graph with three named ends** ([`src/job-graph.ts`](src/job-graph.ts)). After the last step an Omega `decisionStep` routes on the job's state to `merged` or to `waits` (for the gate or for a person). A step that fails leaves by an Omega error route to `stopped`. So how a job ended is a place in the graph, not only a field in a file. An error inside a push or gate step (the network, GitHub, SonarQube) is retried once by Omega's own retry policy; a job that is given up is never retried. Omega's step hooks measure every step, the night log gets one line per job with the end and the step times, and the steps go to `runs/<night>/job-trace.json` through Omega's `FileTraceSink`.

**The two places where NightTrace waits are Omega steps** ([`src/pauses.ts`](src/pauses.ts)). The pause between two rounds is an Omega `waitStep`: the run ends as `waiting` with the reason, and after the time has passed it is resumed and ends as `succeeded`. Omega has no clock here: NightTrace sleeps, and Omega holds the pause and its reason. A pull request that NightTrace may not merge is an Omega `approvalStep`: the run ends as `waiting` with the reason. NightTrace never answers it itself. When a person merged the pull request, the next round answers the approval as approved (Omega: `succeeded`), and when a person closed it, as declined (Omega: `refused`). Omega also keeps when an approval expires (3 days by default): one that still waits after that is named once in the night log as overdue, and keeps waiting. Every pause is kept in `runs/<night>/pauses.json` with what Omega answered.

**An approval survives a kill, and the answer resumes the same Omega run** ([`src/pause-run.ts`](src/pause-run.ts)). When an approval starts to wait, NightTrace keeps the Omega checkpoint of that run in `runs/<night>/pause-checkpoints/` and saves the approval at once. When a person has decided, `runner.resume()` goes on from that checkpoint: the same run that waited ends as `succeeded` or `refused`, in a later round, a later night or after a kill. Omega's journal records tool steps only, and a wait or approval step is not one, so the checkpoint is what carries the waiting run. One test covers the whole way ([`test/approval-recovery.test.ts`](test/approval-recovery.test.ts)): a real process is killed while it asks for the second of three pull requests, the night starts again and asks only for what is missing, a person merges one pull request and closes another, both answers resume their waiting runs, and `npm run verify` reads the pauses and the receipts back.

**Every merge carries its evidence.** When a job reaches an end (merged, left for a person, or given up), the receipts step makes one Omega evidence receipt for it ([`src/receipts.ts`](src/receipts.ts)). The receipt names the commit and holds four checks: the test runs on that commit, the Checker's guard, SonarQube's gate on the pull request, and how the job ended, with the reason. A receipt is `passed` only for a merged job with 3 passing test runs, a passed guard and a passed gate on a known commit. A merged job without all of that gets `warning`, and a check that did not run is `skipped`, never `passed`. Omega puts a sha256 of the content into each receipt, and its store refuses to read a record that was changed later, so `npm run verify` fails when a receipt was edited after the night.

### Tirion

- **Fixer:** `tirion --prompt @<job prompt> --format result-json` in the fork, with the local model, and `--resume <session>` when it needs more turns.
- **Reviewer:** a second Tirion session reads the whole repository at the pull request's commit and answers in JSON: `MERGE`, or `KEEP` with the file and line of each problem ([`src/review-answer.ts`](src/review-answer.ts)).
- **Tirion holds the Fixer to its rules** ([`src/fixer-flags.ts`](src/fixer-flags.ts)). The Fixer is the one agent that changes code, so four more Tirion flags go on every one of its rounds. `--extra-instructions` sends the Fixer's rules as instructions in every round, also in the later rounds whose prompt is one line. `--hooks-config` adds a hook that Tirion runs before each shell command: a commit, a push or a package install is stopped before it runs, and the model reads why. `--shell-sandbox required` makes Tirion refuse a shell command that it cannot run inside its OS sandbox. `--deny-tool` takes away the tools the Fixer never needs: the web, a browser, the screen, MCP servers and publishing a review. The hook is there for a reason we saw: in night 4's Tirion sessions the Fixer ran `npm install` against its rules.
- **One Tirion session per job, also over a kill** ([`src/fix-sessions.ts`](src/fix-sessions.ts)). The first round of a job starts its session under a name NightTrace chooses (`--session-id`, `--resume-existing`). When the night is killed in the middle of a fix and starts again, Tirion reopens that session with the conversation so far, and the prompt tells the model to carry on.
- **Tirion's secrets scan reads every fix** ([`src/secret-scan.ts`](src/secret-scan.ts)). Before a fix is pushed, `tirion secrets scan` runs on the files it changed. A finding stops the job in the guard step.
- **Tirion's own numbers set the budget** ([`src/spend.ts`](src/spend.ts)). Every round's result file (`--format result-json`) says how many tokens and model requests it used. NightTrace counts them per job and stops a job that goes over its budget.
- **Tirion's doctor decides whether a night may start** ([`src/tirion-doctor.ts`](src/tirion-doctor.ts)). Before a night, `tirion doctor --json` checks the machine in about two seconds, without a model call: the settings, whether the model's server answers, the session store, git and the shell sandbox. A night starts only when none of these failed and the sandbox is fully ok.
- **Tirion audits its own fix sessions** ([`src/session-audit.ts`](src/session-audit.ts)). When a fix is done, `tirion sessions export --incident-analysis` gives Tirion's record of that session from its own ledger, with no model call: every tool call, how it ended, and Tirion's list of critical and high findings. A session with a critical finding does not become a pull request. NightTrace keeps the counts and the findings in `runs/<night>/audits/`, not the conversation.
- **Tirion's permission policy gives a second opinion** ([`src/policy-opinion.ts`](src/policy-opinion.ts)). `tirion permissions check edit --target <file> --json` says, with no model call, whether Tirion itself would write a file or stop and ask a person. NightTrace asks it about every file a fix changed, and does not merge a fix where the answer is "Ask".
- **Builder:** Tirion also built NightTrace itself. It wrote the changes into this repository from detailed specs, and every change went through tests and the SonarQube gate.

### SonarQube Cloud

- The Scout reads the issues through the SonarCloud API. The morning report counts them.
- The Checker waits until SonarCloud has analysed the exact commit it pushed before it reads the gate.
- Before any merge, NightTrace asks SonarCloud which commit it analysed. It must be the pull request's latest commit, and the merge uses `gh pr merge --match-head-commit <sha>`, so GitHub refuses the merge if anything was pushed after the check ([`src/exact-sha.ts`](src/exact-sha.ts)).
- NightTrace's own `main` passes the quality gate (see the badge above). Every pull request to this repository waited for the gate on its exact commit before it was merged.

## Safety: why we let it merge

A night only merges a pull request when all of these pass:

1. **Only our forks.** NightTrace works only on repositories in `ALLOWED_FORKS` ([`src/tools.ts`](src/tools.ts)), never on the upstream repository.
2. **Only code and tests.** NightTrace changes JavaScript and TypeScript code inside folders (`lib/`, `src/`, `test/`, ...) and any file in `lib/` and `test/` ([`src/scope.ts`](src/scope.ts)). It never changes files at the top of the repository such as `package.json` (except in a package update) or config files, folders that start with a dot such as `.github/`, dependencies, build output or type declarations. Anything else goes to the "Needs a person" list.
3. **The guard and the Reviewer refuse cheating fixes:** deleted test files, fewer test cases, changes that only add comments, assertions that are always true (such as `assert.ok(true)`), package "updates" that move to a lower version, and packages that need a newer Node than the project supports. They also refuse fixes that weaken a test: a changed test input or expected value, or fewer assertions ([`src/test-integrity.ts`](src/test-integrity.ts)). And they refuse fixes that switch a check off instead of fixing the code ([`src/switched-off.ts`](src/switched-off.ts)): a comment that tells SonarQube, ESLint, TypeScript or a coverage tool to look away, a test that is skipped or made the only one that runs, a removed test, a deleted test file in any folder, and a longer test timeout. The guard runs before the push. A rewrite that may change what the code does waits for a person: a changed regular expression, a 32-bit cut such as `| 0` that becomes a `Math` call, or a dropped line break at the end of a file ([`src/risky-rewrite.ts`](src/risky-rewrite.ts)).
4. **Tests pass 3 times in a row.**
5. **The SonarQube gate passes on the pull request's latest commit**, and only that commit is merged. With `NIGHT_MAIN_GATE=hold`, nothing is merged while the gate on `main`'s latest commit is red or unknown; by default the pull request's own gate decides, and `main`'s gate at the start and the end of the night is shown in the Morning Brief ([`src/main-gate.ts`](src/main-gate.ts)).
6. **Merging is opt-in.** NightTrace merges only with `AUTO_MERGE=low-risk`; without it, the Checker and the Reviewer leave every pull request for a person. Our nights use `low-risk`. Even then, the Checker merges only a small fix itself: a risk score of 40 or less, at most 15 changed lines, no test file changed and no major version update. Every other pull request goes to the Reviewer.
7. **The Reviewer agrees** for every pull request the Checker did not merge: a second Tirion reads the whole repository and must give a valid `MERGE` answer in JSON. It only reads: it runs in Ask mode with read-only tools, so no shell command runs and no file changes, whatever the pull request's files say ([`src/agents/reviewer.ts`](src/agents/reviewer.ts)).
8. **One night at a time.** A lock file holds the running night's process id ([`src/lock.ts`](src/lock.ts)).
9. **The target's code never gets NightTrace's keys or the logins.** `npm install`, `npm test` and the other npm commands of the target repository, and Tirion with every command it runs, get a clean environment without NightTrace's keys. They run inside bubblewrap, where `~/.config/gh` and `~/.ssh` are empty and `~/.npmrc`, `~/.git-credentials`, `~/.netrc` and NightTrace's `.env` are blank ([`src/run.ts`](src/run.ts)). Without a working bubblewrap they run with the clean environment only.
10. **No secret leaves in a fix.** Before a fix is pushed, `tirion secrets scan` reads the files it changed. A file with something that looks like a key or a token stops the job in the guard step, and the report names the place, never the value ([`src/secret-scan.ts`](src/secret-scan.ts)).
11. **Each agent may do only its own outside actions.** An Omega access policy denies everything it does not grant: the Fixer may change a job branch and nothing else, the Checker pushes, opens and merges, the Reviewer merges. Every decision goes into `runs/<night>/audit.json`, Omega's audit log with a hash chain, and `npm run verify` checks the chain ([`src/access.ts`](src/access.ts)).
12. **A job has a token budget.** Tirion reports the tokens of every round. NightTrace adds them up with Omega's spend budget (`accrueSpend`, `evaluateSpendBudget`), and a job that went over 1,000,000 tokens gets no further round. In nights 3 and 4 no merged job used more than 635,192 tokens, and the three largest jobs, with 1.4 to 2.1 million, all gave up in the end ([`src/spend.ts`](src/spend.ts)).
13. **Two sets of rules must agree before a merge.** NightTrace has its own rules for what a fix may touch. Before a push it also asks the policy Tirion itself works under, `tirion permissions check`, about every changed file. Where Tirion would stop and ask a person (a file that runs code later or grants permissions), the fix still becomes a pull request and NightTrace does not merge it. In a package update, `package.json` and its lock file are the files the job was asked to change, so there the answer is kept and is not a hold ([`src/policy-opinion.ts`](src/policy-opinion.ts)).
14. **No secret leaves in NightTrace's own words.** A program that fails likes to repeat its settings in the error. So every line of the night log, every pull request text and comment, the morning report and the Morning Brief pass through Omega's secret redaction first. Omega knows the shapes of tokens, and NightTrace also gives it the values of the night's own secrets, so a token that an error repeats becomes `[redacted]`. `npm run verify` reads every run file again and fails when redaction would still change one ([`src/redact.ts`](src/redact.ts)).
15. **A package update takes the newest version that fits, and never a brand-new one.** The newest version of a package is often one the project cannot take. The Scout asks the registry about every version in between and takes the newest whose Node range and needed packages fit the project. It passes over a version released in the last 3 days, as Renovate's best-practices preset does: a release published by mistake or by a stolen login is usually pulled back within days. When no version fits there is no job, and the night log says why. Night 5 gave up 3 of its 4 jobs for these reasons, after installing each one ([`src/version-fit.ts`](src/version-fit.ts)).

Each morning report has a **Safety checks** section that lists what these checks stopped that night.

Tirion itself is on a short lead in every call, the Fixer's and the Reviewer's: it may not start helper agents (`--no-subagents`), it saves nothing to its own memory between jobs (`--no-memory-auto-save`), and one turn may make at most 150 model requests (`--max-model-requests`). The number comes from our own nights: in 251 saved Tirion runs half needed 9 requests or fewer, the largest good one needed 108, and one runaway made 332. Network requests stay refused, as before.

### The guard drill

Before a night touches the target repository, NightTrace gives each guard the mistake it was written for ([`src/drill.ts`](src/drill.ts)). There are 17 traps and 5 controls. A trap is a bad change that one of our nights really made or tried, or a rule that must go to a person. A control is a good change from the same nights. The night starts only when every trap is stopped and every control is allowed, so a guard that stops nothing fails the drill, and so does a guard that refuses everything. The result is saved as `runs/<night>/drill.json` and one line goes into the night log. `NIGHT_DRILL=off` skips it and says so in the log.

```
PASS  T1   trap     a test's input is changed so the issue goes away (night 1, express): stopped: it changes a test's input in test/app.router.js ...
PASS  T3   trap     an assertion that can never fail is added (night 2, ws, PR #7): stopped: it adds an assertion that is always true ...
PASS  T4   trap     an assertion is made weaker (night 4, mathjs): stopped: ... (deepStrictEqual became deepEqual), so the test checks less
PASS  T7   trap     a package update needs a newer Node than the project supports (night 4, mathjs, c8 12.0.0): stopped: needs Node 20+, but the project supports Node 18
PASS  C1   control  NaN to Number.NaN in code: the same value (night 4, mathjs): allowed

guard drill passed: 17 of 17 traps stopped, 5 of 5 safe changes allowed
```

The drill checks the guards of this build. It does not ask Tirion to fix a trap and it does not scan anything with SonarQube, so it does not prove how the model behaves.

The same 22 cases also run as an **Omega evaluation suite** ([`src/drill-eval.ts`](src/drill-eval.ts)). A small Omega workflow takes a case, runs the guards on it in an Omega tool and ends in the node `stopped` or `allowed`. Omega's `WorkflowEvalRunner` runs it once per case and judges each run: the workflow must succeed, a trap must end in `stopped` and a safe change in `allowed`. The result is saved as `runs/<night>/drill-eval.json`, and a failed evaluation stops the night like a failed drill.

### The mutation demo

The drill asks whether the guards stop a bad change. `npm run mutants` asks the question one level up: would our tests notice if a guard itself were broken ([`src/mutants.ts`](src/mutants.ts))? It copies the built code to a temp folder and plants one small defect at a time in a safety check, for example "a job counts as verified although one of its test runs failed" or "a review that says MERGE but lists problems still merges". Then it runs the test file of that check. A test must fail. The same tests run on the untouched copy first and must pass, so a failure comes from the defect alone.

```
CAUGHT  failed-test-run: a job counts as verified although one of its test runs failed (test/evidence.test.ts)
CAUGHT  merge-with-findings: a review that says MERGE but lists problems still merges (test/review-answer.test.ts)
CAUGHT  older-commit-analysed: a pull request may merge although SonarQube analysed an older commit (test/exact-sha.test.ts)
...
mutation demo passed: 11 of 11 planted defects caught by the tests
```

The eleven defects are chosen by hand in the checks that decide about a merge: the evidence, the Reviewer's answer, the exact commit, the gate, fake assertions, the merge switch, the scope and the Auditor's verdict. This is a small demonstration, not a mutation score of the whole code base. It also runs as a test, so a safety check that loses its test fails the build.

## The Auditor: checking what was already merged

A green gate and passing tests do not prove that a merge was right. In night 3 NightTrace merged three small changes on the winston fork that passed everything and were still wrong: a test script that must fail with an unhandled rejection got a `.catch(() => {})`, so it no longer did its job. A person found it. The Auditor is the part that looks again after the merge, so the next night does not repeat the mistake.

After the Reviewer, every round rechecks a few pull requests NightTrace already merged ([`src/audit-step.ts`](src/audit-step.ts), [`src/agents/auditor.ts`](src/agents/auditor.ts)). `npm run audit` does the same by hand and changes nothing on the fork. There are five checks ([`src/merge-checks.ts`](src/merge-checks.ts)):

| Check | Question | Who answers |
|---|---|---|
| guards | Would today's guards and lessons still let this diff through? | code |
| issueClosed | Did SonarQube close the issue after it analysed the merge? | SonarQube |
| mainGate | Is the gate of the main branch still green? | SonarQube |
| testsReach | If the changed file is broken on purpose, do the tests notice ([`src/break-test.ts`](src/break-test.ts))? | the fork's own tests |
| purpose | Does the changed code still do what it is there for ([`src/purpose-check.ts`](src/purpose-check.ts))? | Tirion, read-only |

The verdict is given by code, not by a model. BAD: the guards or the issue check fail. SUSPECT: the purpose or the tests check fails. UNKNOWN: the main gate fails or any check did not run. SOUND: everything passed. A check that did not run is never a pass, and Tirion's opinion alone never makes a merge BAD.

The Auditor never merges. For a BAD merge, or when both weak checks fail, it writes the finding to Omega's memory and asks Tirion for a **lesson**: a small pattern, as data, that would have stopped the change ([`src/lesson-proposal.ts`](src/lesson-proposal.ts)). Code proves the lesson in a second process: it must stop the bad change, let safe changes through, not be too narrow, and not stop merges that were sound ([`src/lessons.ts`](src/lessons.ts)). A proved lesson is only a proposal. A person accepts it with `npm run lessons -- accept <name>`, and from then on it is one more guard for the Checker and the Reviewer ([`src/lesson-guard.ts`](src/lesson-guard.ts)). A lesson can only block; it can never allow something the guards refuse. Before every night each accepted lesson is run against its own mistake again, and the night does not start if one no longer stops it.

A person can also mark a merge as wrong: `npm run lessons -- mark <repo> <pr> bad "<reason>"`. The Morning Brief and `npm run verify` then say **found by a person**, never found by the Auditor.

With `NIGHT_AUDIT_REVERTS=on` the Auditor may open a pull request that undoes a merge, on the branch `nighttrace-revert/pr-<n>`. It never merges it, the Reviewer never looks at that branch, and Omega's access policy and side-effect ledger make sure it is opened once. The setting is off unless you turn it on.

`npm run verify` checks these records again (the check **Merge audit**), and the Morning Brief has a block **What I learned last night**. An error in the Auditor never stops the night.

## The site: a night on one screen

`npm run site` writes one static page per published night into `docs/`, and `index.html` is the newest night ([`src/site.ts`](src/site.ts)). [The published pages](https://vitatakhil.github.io/nighttrace/) are on GitHub Pages. There is no server and nothing live: a page is a picture of what the run files say.

A page starts with one big number (how many fixes were merged), one sentence, and a bar that shows how the jobs ended; a night without a merge is grey and says "No fix was merged" ([`src/hero.ts`](src/hero.ts)). Below it are the night's totals, every job with the path it took through the crew (picked, fix, tests, guard, pull request, SonarQube, merged) and the time of each step, the job's numbers, its own lines from the night log, a timeline by hour, the checks of `npm run verify` with their detail, the repo map, and the table of all nights. When the Auditor or a person found that a merge should be undone, the job says so.

Every number and every line is read from the saved run files by code ([`src/site-data.ts`](src/site-data.ts)); no model writes a word of it. The one exception is an honest note under the headline, which a person writes in [`docs/site-notes.json`](docs/site-notes.json): nights 3 and 7 have one because some of their merges were wrong, and night 6 because it merged nothing. Text from outside (a SonarQube message, a package name, a log line) is put on the page as text, never as markup. Job titles are short: a package shows its versions, a SonarQube job its kind and file.

## Crash recovery and the pull-the-plug test

NightTrace saves its place after every step, in `runs/<night>/`:

| File | What it holds |
|---|---|
| `checkpoint.json` | Omega's last checkpoint of the round's workflow |
| `journal.jsonl` | Omega's durable task journal |
| `state.json` | Round, finished and gave-up job ids, stop time |
| `jobs/<job>.job.json` | Each job's status, Tirion session, pull request number |
| `starts.json` | Every start of the night process, with its time |
| `reviews.json` | The Reviewer's decisions, so a pull request is not reviewed twice |
| `receipts.json` | One Omega proof receipt for every job that reached an end, in Omega's own store |
| `job-journal.jsonl` | Omega's durable journal of the job workflows: one record for every step of every job |
| `job-trace.json` | Omega's trace of the job workflows |
| `job-children/` | Omega's checkpoints of the round's children, one file per round |
| `pauses.json` | Every pause of the night as an Omega wait or approval step: the reason and what Omega answered |
| `pause-checkpoints/` | The Omega checkpoint of every approval that waits. The person's answer resumes that run |
| `remembered.json` | The jobs the Lead left out because an earlier night gave up on them, with the night and the reason |
| `policy/<job>.json` | What Tirion's own permission policy said about the files the job changed: how many it allows, which ones it would ask a person about and why, and the hold when there is one ([`src/policy-opinion.ts`](src/policy-opinion.ts)) |
| `audits/<job>.json` | Tirion's own audit of the session that made the job's fix: tool calls by kind, errors, denials, and Tirion's critical and high findings. The counts and findings only, not the conversation ([`src/session-audit.ts`](src/session-audit.ts)) |
| `tirion-doctor.json` | What Tirion's own doctor said before the night: the version, the counts and the status of the checks a night depends on. Names and statuses only ([`src/tirion-doctor.ts`](src/tirion-doctor.ts)) |
| `subagents.store`, `fix-sessions.json` | Omega's session store of the Fixer's Tirion rounds (Omega keeps it encrypted), and the same list in plain JSON: job, round, how it ended, and which round a stop of the night cut off ([`src/fix-sessions.ts`](src/fix-sessions.ts)) |
| `spend.json` | The tokens, rounds and model requests of every job, and which jobs the token budget stopped ([`src/spend.ts`](src/spend.ts)) |
| `audit.json` | Omega's audit log: every decision of the access policy (who may change a branch, push, open or merge a pull request), allowed or denied. Each entry holds the hash of the entry before it ([`src/access.ts`](src/access.ts)) |
| `effects.sqlite`, `effects.json` | Omega's side-effect ledger: every pull request opened, comment made and merge done by the night, one row each. A comment is claimed in the ledger before it is made, so a restart after a kill does not make it twice ([`src/effects.ts`](src/effects.ts)). `effects.json` is the same list as plain text |

```mermaid
sequenceDiagram
    participant Runner as scripts/run-night.sh
    participant Night as NightTrace
    participant Disk as runs/night/
    Night->>Disk: checkpoint, journal and job card after every step
    Note over Night: SIGKILL (power cut)
    Runner->>Night: start again after 30 seconds
    Night->>Disk: read checkpoint, state and job cards
    Night->>Night: resume at the saved step, skip finished jobs
```

A night always goes on from its last finished step. If the kill hits Tirion in the middle of a fix, the fix step runs again on the same branch, in the same Tirion session, with the conversation so far ([`src/fix-sessions.ts`](src/fix-sessions.ts)). In nights 2 and 3, before this was built, it was a new session. The branch and the pull request are reused, so a job never gets a second branch or pull request, and the tests, the guard and the gate still run after the fix.

**A kill in the middle of a gate fix** (Tirion's second try after a failed SonarQube gate) cannot let test runs from an older commit count for a newer one. The job keeps the commit its test runs ran on. On the next start, uncommitted changes go to `git stash` (kept, not deleted) and the gate fix starts again; a commit newer than the test runs gets the tests and the guard again, and is pushed, before SonarQube's result on that exact commit counts. [`test/gate-restart.test.ts`](test/gate-restart.test.ts) rebuilds what a kill leaves at each point: during the fix, after its tests, after its commit, after its push. A gate fix whose push fails gives up at once, with no evidence and no merge.

**Stopping a night.** Tirion and the commands it runs are in their own process group, so stopping only the night process used to leave them running. [PR #26](https://github.com/vitatAkhil/nighttrace/pull/26) fixed this:

- **Closing the terminal, Ctrl+C or `kill`:** the night stops Tirion and every program it started, writes a line such as `got SIGHUP (the terminal was closed): stopped npm test (136793), node (136805), ...` to the log, and exits. `scripts/run-night.sh` passes the stop on and does not start the night again.
- **`kill -9` or a power cut:** nothing can catch it. Every program a night starts carries the mark `NIGHTTRACE_RUNS=<runs folder>`, so the next start finds what is still running from the stopped night, stops it before it does any work, and logs it ([`src/leftovers.ts`](src/leftovers.ts)).
- **`scripts/pull-the-plug.sh`** waits until Tirion has been fixing a job for a minute, then sends SIGKILL to the night process and every program under it at once.

**Night 2, 20 Dec** ([`runs/night2-plug.log`](runs/night2-plug.log), [`runs/night2-watch.log`](runs/night2-watch.log)):

| Time (IST) | What happened |
|---|---|
| 11:33:30 | Night started on the ws fork |
| 14:03:29 | `PLUG PULLED: sent SIGKILL to process group 4007888` |
| 14:04:01 | The runner started the night again (start 2) |
| 14:04:08 | `skip sonar-AaKRuWTffV6pZh3am3Wc (done: ready-for-review)` and 9 more lines like it: every finished job was skipped, and no pull request was opened twice |

By 14:03 night 2 had already finished all its safe work, so that kill hit a night that was waiting. Night 2 also counted its rounds from 1 again after the restart; since [PR #19](https://github.com/vitatAkhil/nighttrace/pull/19) a restarted night keeps its round number too.

**Night 3, 20 Dec** ([`runs/night3-plug.log`](runs/night3-plug.log), [`runs/night3-watch.log`](runs/night3-watch.log)), killed twice while Tirion was fixing a job:

| Time (IST) | What happened |
|---|---|
| 23:00:04 | Night started on the winston fork |
| 23:38:23 | `PLUG PULLED: sent SIGKILL to the night process and all 3 processes under it, Tirion included`, while Tirion was fixing `sonar-AaKUA-pki3wRhyAg8sdx` |
| 23:38:54 | Start 2: `skip ... (done: ...)` for every finished job, then `sonar-AaKUA-pki3wRhyAg8sdx: resume at fix` |
| 23:56:17 | `PLUG PULLED (test 2)`: SIGKILL to the night process and all 9 processes under it, while Tirion was running the tests for `pkg--types-node` |
| 23:56:48 | Start 3: the finished jobs were skipped again, then `pkg--types-node: resume at fix` |
| 07:00:09 | `the night finished normally`: 12 pull requests merged, each opened once. Both killed jobs were merged ([#7](https://github.com/vitatAkhil/winston/pull/7), [#10](https://github.com/vitatAkhil/winston/pull/10)) |

Our first kill script for night 3 did not find Tirion, because Tirion runs in its own process group, so we ran these two kills by hand. That is how we found the stop problem above. `scripts/pull-the-plug.sh` now finds Tirion.

### Try it yourself

1. Start a short night: `NIGHT_NAME=plugtest npm run night -- --target <path to your fork> --until +40m`
2. Wait until `runs/night-shift.log` shows a `Fixer:` line.
3. Pull the plug: run `pkill -9 -f dist/cli.js` (like a power cut), close the terminal, or press Ctrl+C.
4. Run the same command again, with the same `NIGHT_NAME`.
5. Read `runs/night-shift.log`: it says where it resumed (`resumed at round N, step <step>` or `start 2 of this night`) and skips the finished jobs (`skip <job-id> (done: ...)`). After `pkill -9` it first stops the Tirion that was still running (`still running from the night process that stopped`). The morning report lists both starts.

`scripts/run-night.sh` can also do it for you during a real night: `PLUG_TEST_MINUTES=20 bash scripts/run-night.sh <path to your fork>` kills the night 20 minutes in, while Tirion is fixing a job, and starts it again.

## The Morning Brief

At the end of the night the Reporter writes a one-page Morning Brief and sends it by email, to Slack and to Discord ([`src/brief.ts`](src/brief.ts), [`src/deliver.ts`](src/deliver.ts)). Like the report, every number in it comes from the saved job state and the night log, not from a model.

The lines come in the order a person needs them in the morning ([`src/brief-lines.ts`](src/brief-lines.ts)): what was merged; what waits for you and what was refused; the proof receipts Omega holds; how the night recovered (each stop of the process, and the approvals Omega holds and resumed); the night's safety records ([`src/brief-safety.ts`](src/brief-safety.ts): the guard evaluation, the outside actions asked and refused, the actions done, the tokens the local model used and any job stopped at its budget); what the Auditor learned ([`src/brief-learned.ts`](src/brief-learned.ts): the merges it rechecked, any merge that should be undone and who found it, and the lessons that wait for you); the SonarQube gate; and the run time, in total and as the longest stretch without a stop. The picture below is the email of night 7, sent at 08:00 on 23 Dec. Later that day we found that 6 of its 115 merges were wrong; [What the nights taught us](#what-the-nights-taught-us) tells which.

<img src="docs/morning-brief-night7.png" alt="Night 7 Morning Brief: 115 fixes merged, SonarQube issues 461 to 309, 361 of 363 test runs passed, one stop picked up again 1 second later, two merges the Auditor says should be undone, main's quality gate blocked" width="600">

- **Email:** one email for each person in `MAIL_TO`, greeted by their own name from `MAIL_NAME`, sent through Gmail with an app password. The layout fits a laptop and a phone.
- **Slack and Discord:** a short card through an incoming webhook.
- **No good news that is not there:** a pull request that still waits for SonarQube's gate is under "Needs you" in every channel, and the email of a night without a merge says "No fix was merged" in grey ([`src/headline.ts`](src/headline.ts)).
- It is sent once per night, even after a restart (`runs/<night>/delivered.json`). A copy is kept as `runs/<night>/morning-brief.html`.
- A channel with no setting is skipped. A failed send is logged and never stops the night.
- A fix counts as verified only from the evidence the Checker saved on its exact commit: 3 passing test runs, the guard and the gate ([`src/evidence.ts`](src/evidence.ts)). A merged or waiting status alone is never counted.

## Run it yourself

You need Linux or WSL2 (we used Ubuntu on WSL2), Node.js 22.18 or newer, git, the [GitHub CLI](https://cli.github.com/) logged in, [Ollama](https://ollama.com/) with `ollama pull qwen3-coder`, and the Tirion CLI on your `PATH`.

1. Fork a JavaScript or TypeScript repository with a working `npm test`. NightTrace uses the branch `master`, so rename the fork's default branch if it has another name. Clone your fork.
2. Add the fork to [SonarQube Cloud](https://sonarcloud.io/) with automatic analysis.
3. Add the fork to `ALLOWED_FORKS` in [`src/tools.ts`](src/tools.ts). NightTrace refuses any other repository.
4. Set up NightTrace:
   ```bash
   git clone https://github.com/vitatAkhil/nighttrace && cd nighttrace
   npm install && npm run build
   cp .env.example .env   # set TARGET_REPO, SONAR_PROJECT_KEY, and AUTO_MERGE=low-risk to let it merge
   ```
5. Run a night: `NIGHT_NAME=night1 bash scripts/run-night.sh <path to your fork>`. It runs until 07:00 and at least 6 h 10 min, restarts the night if it stops (at most 6 starts), and logs every start to `runs/<night>-watch.log`.
6. In the morning, read the Morning Brief in your email (with `NIGHT_DELIVER=on`), `runs/<night>/morning-report.md`, or the issue on your fork.

| Setting | Default | What it does |
|---|---|---|
| `TARGET_REPO` | | Your fork, such as `you/winston` |
| `SONAR_PROJECT_KEY` | | The fork's SonarCloud project key |
| `SONAR_TOKEN` | empty | Needed only for a private SonarCloud project |
| `MODEL_NAME` | | The Ollama model Tirion uses. Our nights used `qwen3-coder:latest` |
| `NIGHT_STOP` | `07:00` | Stop time in `NIGHT_TZ` (default `Asia/Kolkata`) |
| `NIGHT_LAST_JOB` | one hour before the stop | No new jobs after this time |
| `NIGHT_DRILL` | `on` | The guard drill before every night. `off` skips it |
| `TIRION_MAX_REQUESTS` | `150` | The most model requests one Tirion turn may make |
| `NIGHT_JOB_WORKFLOW` | `on` | Each step of a job runs as a step of an Omega workflow of that job. `off` runs the steps directly |
| `NIGHT_STEP_RETRY_MS` | `5000` | How long Omega waits before it retries a push or gate step after an error |
| `NIGHT_JOBS_MAP` | `on` | The jobs of a round run as children of an Omega map step, each with its own checkpoint. `off` keeps one jobs step |
| `NIGHT_DOCTOR` | `on` | Ask `tirion doctor` before a night. A failed check the night depends on, or a shell sandbox that is not fully ok, stops the start. `off` leaves the doctor out |
| `NIGHT_RELEASE_AGE_DAYS` | `3` | A package update does not take a version released in the last days. `0` turns the wait off |
| `NIGHT_POLICY_OPINION` | `on` | Ask Tirion's permission policy about every changed file before a push. A file it would ask a person about leaves the merge to a person. `off` leaves the second opinion out |
| `NIGHT_SESSION_AUDIT` | `on` | After every fix, ask Tirion for its own record of the session. A critical finding stops the job. `off` leaves the audit out |
| `NIGHT_FIX_SESSIONS` | `on` | The Fixer's Tirion runs under Omega's subagent supervisor, and a fix that was killed carries on in the same Tirion session. `off` runs Tirion directly, with a new session after a kill |
| `NIGHT_JOB_TOKENS` | `1000000` | The token budget of one job. After a round that brings a job over it, the job gets no further round. `off` or `0` only counts |
| `NIGHT_FIXER_STRICT` | `on` | Tirion holds the Fixer to its rules with four flags (rules as instructions, a hook, a required shell sandbox, denied tools). `off` leaves them out |
| `NIGHT_REMEMBER` | `on` | Leave out a job an earlier night on the same repository gave up on for a lasting reason. `off` tries every job again |
| `NIGHT_SECRET_SCAN` | `on` | Run `tirion secrets scan` on the files a fix changed, in the guard step. `off` leaves the scan out |
| `NIGHT_APPROVAL_DAYS` | `3` | After this many days a pull request that still waits for a person is named as overdue in the night log |
| `AUTO_MERGE` | `off` | `low-risk` lets the Checker and the Reviewer merge low-risk fixes. Our nights use `low-risk` |
| `NIGHT_MAX_WAITING_PRS` | `20` | Stop opening pull requests when this many wait for a person |
| `NIGHT_REPORT_ISSUE` | off | `on` opens the morning report as an issue on the fork |
| `NIGHT_DELIVER` | `off` | `on` sends the [Morning Brief](#the-morning-brief) to every channel set below |
| `GMAIL_USER`, `GMAIL_APP_PASSWORD` | empty | The Gmail account that sends the Morning Brief, and its [app password](https://myaccount.google.com/apppasswords) |
| `MAIL_TO` | empty | Who gets the Morning Brief: one address, or several separated by commas. Each person gets their own email |
| `MAIL_NAME` | empty | The names for the greeting (`Hi Sam, Good Morning`), in the same order as `MAIL_TO` |
| `SLACK_WEBHOOK_URL`, `DISCORD_WEBHOOK_URL` | empty | Incoming webhooks for the Slack and Discord cards |
| `PLUG_TEST_MINUTES` | | With `scripts/run-night.sh`: run the pull-the-plug test after this many minutes |

## What the nights taught us

**Night 1** ran on our Express fork for 6.2 hours, and the Reviewer merged 13 pull requests. In the morning we checked every one of them. Among the mistakes:

- [PR #23](https://github.com/vitatAkhil/express/pull/23) moved the `accepts` package down from 2.0.0 to 1.3.9, because npm's `latest` tag pointed to the older version.
- [PR #13](https://github.com/vitatAkhil/express/pull/13) only added a comment, so the SonarQube issue stayed open.
- Three pull requests fixed the same rule in the same file.

Tirion fixed NightTrace before night 2 ([PR #15](https://github.com/vitatAkhil/nighttrace/pull/15)): the Lead skips downgrades and makes one job per rule per file, the Reviewer closes comment-only changes and downgrades, and the report counts every merge.

**Night 2** ran on the ws fork. The local model "fixed" an "add an assertion" issue with `assert.ok(true)`, and it was merged ([ws PR #7](https://github.com/vitatAkhil/ws/pull/7)). An assertion that can never fail hides the issue without testing anything. Now the guard and the Reviewer refuse assertions that are always true, and that SonarQube rule goes to a person ([PR #17](https://github.com/vitatAkhil/nighttrace/pull/17)). Night 2's report also said "Hours worked: 0.1", because after the restart it counted only from the last start. Now it counts from the first start and lists every start ([PR #19](https://github.com/vitatAkhil/nighttrace/pull/19)).

**Night 3** ran on the winston fork. It merged 12 pull requests and gave up 11 package updates, 8 of them because the new version needs a newer Node than winston supports (Node 12). We killed it twice while Tirion was fixing a job, and both times it went on from the saved step. But our first kill script did not find Tirion, because Tirion runs in its own process group. Looking into it, we found that stopping only the night process, or closing its terminal, left Tirion and its commands running, so a restarted night could run two Tirions on one branch. Now a stopped night stops everything it started, and a new start stops what a `kill -9` left ([PR #26](https://github.com/vitatAkhil/nighttrace/pull/26)). Night 3 also titled a pull request `Update async from  to 3.2.6`: winston's packages were not installed when the Scout looked, so npm gave no version. Now the Scout uses the version `package.json` asks for ([PR #28](https://github.com/vitatAkhil/nighttrace/pull/28)).

**Night 7** ran on our CyberChef fork and merged 115 pull requests; SonarQube's open issues went from 461 to 309. Every merge passed CyberChef's 2,619 tests three times and its own gate. Afterwards every merge was read, and old and new code were compared. Six were wrong:

- [#111](https://github.com/vitatAkhil/CyberChef/pull/111) made a regular expression "simpler", so **Defang IP Addresses** no longer found an address inside a sentence. [#115](https://github.com/vitatAkhil/CyberChef/pull/115) did the same to **Generic Code Beautify**, which then broke code.
- [#105](https://github.com/vitatAkhil/CyberChef/pull/105) turned `| 0` into `Math.trunc`. With the default setting the code divides by zero, and highlighting in **To Hex** broke.
- [#102](https://github.com/vitatAkhil/CyberChef/pull/102) also dropped the last line break of its file, which fails the project's own lint.
- [#14](https://github.com/vitatAkhil/CyberChef/pull/14) (jq-web) and [#20](https://github.com/vitatAkhil/CyberChef/pull/20) (webpack) updated a package. The tests pass, but tools in the built web app stopped working.

The Auditor called #111 and #115 BAD in the same night, but it called #14 and #20 SOUND. Now a rewrite like the first four waits for a person ([PR #116](https://github.com/vitatAkhil/nighttrace/pull/116)). Nothing catches the last two yet: see [Honest limits](#honest-limits). On 23 December a person decided to repair all six on the fork. Five are undone ([#117](https://github.com/vitatAkhil/CyberChef/pull/117), [#118](https://github.com/vitatAkhil/CyberChef/pull/118), [#120](https://github.com/vitatAkhil/CyberChef/pull/120), [#121](https://github.com/vitatAkhil/CyberChef/pull/121), [#122](https://github.com/vitatAkhil/CyberChef/pull/122)), each on a green gate. #105 is fixed instead of undone ([#119](https://github.com/vitatAkhil/CyberChef/pull/119)), because SonarQube refused the plain undo: with no lines the code now returns 0 before it divides, and four new tests cover the highlighting.

## Tests and coverage

NightTrace has 541 tests in 109 files in [`test/`](test), run with Node's built-in test runner. On `main` all of them pass, and they cover **93.99% of lines, 90.21% of branches and 96.30% of functions** of the built code. To measure it yourself:

```bash
npm run build
node --test --test-force-exit --experimental-test-coverage --test-coverage-include='dist/**' test/*.test.ts
```

SonarQube Cloud shows the coverage too. A GitHub workflow ([`.github/workflows/sonar.yml`](.github/workflows/sonar.yml)) runs all tests with `npm run coverage` on every push to `main` and on every pull request, and sends the report with the scan. So the quality gate also asks for at least 80% coverage on new code. SonarQube counts the lines of the TypeScript source and Node counts the built code, so the two numbers differ a little.

## Honest limits

- The local model makes mistakes. The guard, the tests, the gate and the Reviewer catch most of them, but night 1 shows they did not catch everything at first. Each mistake became a new check.
- NightTrace runs the project's tests, not its production build or its browser tests. In night 7 two package updates passed everything and broke tools in the built web app.
- Mature projects have few issues that a bot should fix. Most open issues in them need a person: `http` URLs in tests, hard-coded IP addresses, or assertions that SonarQube cannot see (131 of winston's 140 issues). NightTrace lists them instead of faking fixes, so a night often runs out of safe work in one or two hours and then re-checks every 30 minutes.
- NightTrace works on JavaScript and TypeScript repositories with `npm test` and a `master` branch, and only changes code and tests ([`src/scope.ts`](src/scope.ts)).
- Night 2's pull-the-plug kill hit a waiting night. Night 3's two kills hit Tirion in the middle of a fix, but we ran them by hand, because the old kill script did not find Tirion ([PR #26](https://github.com/vitatAkhil/nighttrace/pull/26) fixed the script). In night 6 the new script did the kill itself, in the middle of a fix.
- After a `kill -9`, Tirion keeps running until the night starts again and stops it. With `scripts/run-night.sh` that is 30 seconds; without it, until you start the night again.
- After a kill in the middle of a fix, the job carries on in the same Tirion session ([`src/fix-sessions.ts`](src/fix-sessions.ts)): Tirion reopens it with the conversation so far, the files it had changed are still there, and the prompt tells the model to carry on. Whether the model then repeats a step it had already done is up to the model.
- Text from the repository goes into Tirion's prompts between `UNTRUSTED` markers, but that alone cannot stop prompt injection: Tirion also reads the repository's files itself. The Reviewer's Tirion only reads, so injected text cannot make it run a command or change a file, but it could still talk it into a wrong `MERGE`; the Fixer's Tirion can be steered too. The code checks (the guard, the tests, the gate on the exact commit and the `main` guard) decide every merge.
- NightTrace and the target repository's programs run as the same user on the same machine. Inside bubblewrap the login folders and files are hidden, but the user's other files stay readable. Without bubblewrap (or where user namespaces are forbidden) only the clean environment protects the keys.
- Inside bubblewrap the system folders are the real ones (`--dev-bind`), not copies. A program in the sandbox can still write wherever this user may write, except in the hidden login folders. The sandbox hides secrets; it is not a wall against a hostile program.
- The guard and the test-integrity check compare text, not meaning. The header of [`src/test-integrity.ts`](src/test-integrity.ts) lists what they cannot see, for example an assertion that now checks another property. The header of [`src/switched-off.ts`](src/switched-off.ts) does the same for switched-off checks, for example a test skipped with an early return.
- On a pull request SonarQube judges only the new code. Whether `main` as a whole is clean is our own check, and it is a setting: with `NIGHT_MAIN_GATE=hold` nothing merges while the gate on `main`'s latest commit is red or unknown. Without it, several pull requests that each pass can still turn `main` red together, as night 1 on express showed.
- Fewer merges by design: a pull request whose latest commit has no saved test runs or no SonarQube analysis waits for a person instead of being merged.
- Nights before 21 Dec saved no Checker evidence, so a Morning Brief made again for them would count 0 verified fixes.
- Tirion's `--output-schema` would let Tirion itself hold the Reviewer's answer to a JSON schema, but Tirion refuses that flag for a local Ollama model. NightTrace stays local, so the Reviewer's JSON answer is checked by NightTrace's own code ([`src/review-answer.ts`](src/review-answer.ts)).
- The hook that stops the Fixer's commits, pushes and installs reads the text of a shell command. A command that hides those words, for example inside a script file, is not seen. The hidden logins and the guard are the checks behind it.
- No mutation testing: NightTrace does not prove that the tests would catch a wrong fix. It runs the tests three times and checks that the fix did not make them weaker.
- The guard drill tests the guards with recorded mistakes. It is not a trial run of the model.
- The mutation demo plants 11 defects chosen by hand in the safety checks. It is not a mutation score of the whole code base.
- The Auditor's question to Tirion is weak with the local model. We asked it about three merges on the winston fork that a person had found wrong, and it called all three sound. The break test flagged all three. This is why Tirion's opinion alone never makes a merge bad, and why a person can mark a merge with `npm run lessons`.
- The break test only says whether the tests notice a broken file. A file the tests never run is flagged even when the fix in it is right.
- A lesson is a pattern over the text of a diff. The lesson Tirion proposed for the first winston mistake stops that change and would miss the same mistake written with `function` in place of an arrow.
- No lesson is accepted yet. In night 7 the Auditor rechecked 66 of the 115 merges: 13 SOUND, 6 SUSPECT, 2 BAD, and 45 UNKNOWN, mostly because the gate on `main` was red. Both BAD verdicts were right, but two of the 13 SOUND merges were wrong (package updates that only break the built web app). It found no lesson that passed its proof. In night 6 every verdict was UNKNOWN. A run of an hour and a half on the winston fork was a trial, not a night.
- The map step's kill-and-resume is proven by a test that kills a real process. Nights 2 and 3, whose kills are shown above, ran before the map step.

## Project structure

```
nighttrace/
├── src/
│   ├── cli.ts              start, preflight checks, one-night lock
│   ├── night.ts            Omega workflows, rounds, resume, idle re-checks
│   ├── agents/             scout.ts, lead.ts, jobs.ts (Fixer and Checker), reviewer.ts, report.ts, auditor.ts (npm run audit: rechecks what was merged)
│   ├── checkpoint.ts       saves Omega checkpoints
│   ├── starts.ts           every start of a night
│   ├── exact-sha.ts        exact-commit checks before a merge
│   ├── fake-assert.ts      finds assertions that are always true
│   ├── test-integrity.ts   finds fixes that weaken a test
│   ├── switched-off.ts     finds fixes that switch a check off
│   ├── risky-rewrite.ts    finds rewrites that may change what the code does; they wait for a person
│   ├── scope.ts            which files a night may change
│   ├── gate-jobs.ts        jobs from main's quality gate: files with new duplicated lines
│   ├── secret-scan.ts      Tirion's secrets scan over the files a fix changed
│   ├── tirion-doctor.ts    Tirion's own doctor before a night: the model answers and the shell sandbox works
│   ├── repo-map.ts         the repo map: what NightTrace knows about the repository before the first job
│   ├── session-audit.ts    Tirion's own audit of every fix session; a critical finding stops the job
│   ├── policy-opinion.ts   Tirion's permission policy as a second opinion on every changed file
│   ├── evidence.ts         what the Checker saw on each commit
│   ├── receipts.ts         one Omega proof receipt for every ended job
│   ├── job-workflow.ts     one Omega workflow per job, a step for each job step
│   ├── job-graph.ts        the job's graph: three named ends, error routes, retry, step times
│   ├── round-map.ts        the jobs of a round as children of an Omega map step
│   ├── pauses.ts           the wait between rounds and the wait for a person, as Omega steps
│   ├── pause-run.ts        one pause as an Omega run, and the checkpoint an approval is resumed from
│   ├── verify-omega.ts     verify's checks of the job steps and of the pauses
│   ├── verify-graph.ts     verify's check of the job graph: Omega's trace against its journal and the job cards
│   ├── remembered.ts       give-ups of earlier nights that are not tried again
│   ├── npm-reason.ts       why npm refused a package update, in one line, from npm's own output
│   ├── version-fit.ts      which version a package update takes: the newest that fits the project and is old enough
│   ├── memory.ts           the same give-ups in Omega's memory store, kept across nights
│   ├── effects.ts          outside actions (a pull request, a comment, a merge) written once to Omega's side-effect ledger
│   ├── verify-effects.ts   verify's check of that ledger against the job cards
│   ├── access.ts           who may do what: Omega's access policy and its audit log with a hash chain
│   ├── verify-audit.ts     verify's check of that audit log
│   ├── spend.ts            a token budget for each job, counted and judged with Omega's spend budget
│   ├── redact.ts           Omega's secret redaction on everything NightTrace writes or sends
│   ├── fix-sessions.ts     Tirion under Omega's subagent supervisor; a killed fix carries on in its own Tirion session
│   ├── review-answer.ts    the Reviewer's fixed input and JSON answer
│   ├── fixer-flags.ts      the Tirion flags that hold the Fixer to its rules
│   ├── untrusted.ts        marks text from outside as data in the Reviewer's and the Fixer's prompts
│   ├── quality-gate.ts     SonarQube gate snapshots: new code and overall
│   ├── main-gate.ts        main's gate: kept as evidence, and a hold when asked
│   ├── run.ts              runs the target repository's programs with a clean environment
│   ├── lock.ts             one night at a time
│   ├── morning.ts          safety-check lines, morning report issue
│   ├── brief*.ts           the Morning Brief: facts from the saved state, email and chat cards
│   ├── headline.ts         the words that say how a night went, also for a night with no merge
│   ├── deliver.ts          sends the Morning Brief by email (smtp.ts), Slack and Discord
│   ├── leftovers.ts        stops what a stopped night left running
│   ├── publish.ts          checks a night's files for secrets before they are committed
│   ├── seal.ts             npm run seal: the SHA-256 sum of every file of a published night, checked by npm run verify
│   ├── site.ts             npm run site: one static page per published night, from the run files only
│   ├── site-data.ts        The facts of a night for its page: jobs, their path and log lines, people's issues, timeline, totals
│   ├── site-page.ts        The page of a night: totals, jobs, timeline, proof checks and the table of all nights
│   ├── site-assets.ts      The style sheet and the small script of the page, as text
│   ├── hero.ts             The top of a night's page and of the morning report: the big number, the sentence and the result bar
│   ├── report-look.ts      The style sheet of the morning report page
│   ├── lessons.ts          Lessons: rules learned from bad merges, as data; they can only block, and a person accepts each one
│   ├── lesson-proposal.ts  From a bad merge to a proposed lesson: Tirion proposes the patterns, code proves them in a second process
│   ├── lesson-cli.ts       npm run lessons: a person marks a merge as wrong, and accepts or leaves a proposed lesson
│   ├── lesson-guard.ts     Lessons as guards: in the Checker's step guard and the Reviewer's rules; the lesson drill before every night
│   ├── audit-step.ts       The Auditor as a step of the night: memory, lesson proposals, and (only when switched on) a pull request that undoes a merge
│   ├── verify-merge-audit.ts  npm run verify's check "Merge audit": every verdict given again by code, every lesson proposal proved again
│   ├── brief-learned.ts    "What I learned last night" in the Morning Brief, read from the Auditor's records
│   ├── merge-checks.ts     The Auditor's checks on a merged pull request, and the verdict by code; a check that did not run is never a pass
│   ├── break-test.ts       The Auditor's break test: would the tests notice if the changed file were broken?
│   ├── purpose-check.ts    The Auditor's question to Tirion, read-only: does the changed code still do what it is there for?
│   ├── verify.ts           npm run verify: checks the published nights again, with no keys
│   ├── mutants.ts          npm run mutants: plants defects in a copy of the safety checks; the tests must catch them
│   ├── drill.ts            npm run drill: the guard drill that runs before every night
│   └── drill-eval.ts       npm run drill:eval: the same cases as an Omega evaluation suite
├── scripts/
│   ├── run-night.sh        the runner our nights use
│   └── pull-the-plug.sh    kills a running night and every program under it with SIGKILL
├── docs/                   the Morning Brief picture and its email icons, and the site's honest notes
├── test/                   node:test tests
└── runs/                   logs and saved state of every night
```

## How this was built

Built during Night Shift (17 to 23 Dec 2026), in my own time, with no employer code, data or secrets.

- **Main build tool: Tirion**, running headless with the local model. It wrote the changes into the files.
- **Claude** helped plan, wrote the detailed specs that Tirion worked from, and checked Tirion's results before each commit.
- **Agents:** Omega. **Checks:** SonarQube Cloud. **Local model:** Ollama.

## License

[Apache-2.0](LICENSE)