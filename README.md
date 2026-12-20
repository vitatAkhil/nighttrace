# NightTrace

[![Quality Gate Status](https://sonarcloud.io/api/project_badges/measure?project=vitatAkhil_nightcrew&metric=alert_status)](https://sonarcloud.io/summary/new_code?id=vitatAkhil_nightcrew)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

NightTrace is a team of six agents that works on a real open-source repository while you sleep. It fixes SonarQube issues and outdated packages, tests every fix, opens a pull request, waits for the SonarQube quality gate on the exact commit, reviews its own pull requests with a second agent, and merges only what is safe. In the morning it writes a report of what it did, what it stopped, and what needs a person.

It is built with the three Night Shift tools: **Tirion** fixes and reviews the code, **Omega** runs the agents and saves their progress, and **SonarQube Cloud** finds the issues and gates every merge. The model runs locally (qwen3-coder on Ollama), so a night costs $0.

## Results

Every time below comes from [`runs/night-shift.log`](runs/night-shift.log). The pull requests are on our forks of real projects, never on the upstream repositories.

| Night | Target | Ran (IST) | Untouched | Pull requests | Proof |
|---|---|---|---|---|---|
| Night 1 | [expressjs/express](https://github.com/vitatAkhil/express/pulls?q=is%3Apr+head%3Anighttrace) | 19 Dec 23:00 to 20 Dec 07:00 (last start 00:47) | 6 h 12 min | The Reviewer merged 13; we checked every one in the morning | [`runs/night1d/`](runs/night1d), [what it taught us](#what-the-nights-taught-us) |
| Night 2 | [websockets/ws](https://github.com/vitatAkhil/ws/pulls?q=is%3Apr+head%3Anighttrace) | 20 Dec 11:33 to 20:05 | 8 h 32 min | 6 merged, 1 left for a person, 3 gave up | [`runs/night2/`](runs/night2), [pull-the-plug log](runs/night2-plug.log), [morning report](https://github.com/vitatAkhil/ws/issues/8) |
| Night 3 | [winstonjs/winston](https://github.com/vitatAkhil/winston/pulls) | 20 Dec 23:00 to 21 Dec 07:00 | running | | pull-the-plug test set for the middle of a fix |

- **Night 2's pull-the-plug test.** At 14:03:29 a script sent SIGKILL to the night's whole process group, like a power cut. The runner started the night again at 14:04:01. It went on from its saved state, skipped the jobs it had already finished, and opened no pull request twice. See [Crash recovery](#crash-recovery-and-the-pull-the-plug-test).
- **No person touched a night while it ran.** Night 2 was stopped by its owner at 20:05, after 8.5 hours, so the night 3 changes could be added.
- **Before night 1** we tried NightTrace on [node-schedule](https://github.com/vitatAkhil/node-schedule/pulls?q=is%3Apr): 5 merged, 2 closed.

## How it works

```mermaid
flowchart LR
    S["Scout<br/>reads SonarQube issues<br/>and outdated packages"] --> L["Lead<br/>picks up to 6 safe jobs"]
    L --> F["Fixer<br/>Tirion fixes one job"]
    F --> C["Checker<br/>tests 3 times, guard,<br/>pull request, gate on the exact commit"]
    C --> R["Reviewer<br/>Tirion reads the whole repository,<br/>then merges, closes or leaves it for a person"]
    R -->|"every 30 minutes until the last-job time"| S
    R --> P["Reporter<br/>morning report and GitHub issue"]
```

| Agent | What it does |
|---|---|
| **Scout** | Reads the open SonarQube issues of the fork and runs `npm outdated`. |
| **Lead** | Picks at most 6 jobs per round: one job per rule per file, only in `lib/` and `test/`. It skips jobs that are finished, that already have a pull request, or that only a person can judge (hard-coded IPs, `http` URLs in tests, weak hashes, "add an assertion" issues). Those go to the "Needs a person" list. |
| **Fixer** | Runs Tirion headless in the fork, with a prompt for one job. If Tirion stops before it says `JOB DONE`, the Fixer resumes the same Tirion session. |
| **Checker** | Runs the tests 3 times, then the guard (see [Safety](#safety-why-we-let-it-merge)). It pushes a branch, opens a pull request, waits until SonarCloud has analysed that exact commit, and reads the quality gate. If the gate fails, Tirion gets the SonarQube issues and one more try. |
| **Reviewer** | After each round it looks at every open NightTrace pull request again. Tirion reads the whole repository at the pull request's commit, in a separate git worktree, and answers `MERGE` or `KEEP` with a reason. For each changed test it must write what the test checked before and after. The reason is written on the pull request. |
| **Reporter** | Writes the morning report (Markdown and HTML) from the saved job state, not from a model, and opens it as an issue on the fork. |

The six agents run as five Omega tools: the Fixer and the Checker are the two halves of the Jobs tool.

When no safe work is left, the night waits and checks SonarQube again every 30 minutes until the last-job time, one hour before the stop time.

## How we use the Night Shift tools

### Omega

| Omega API | Where | What for |
|---|---|---|
| `defineWorkflow`, `inputStep`, `toolStep`, `outputStep` | [`src/night.ts`](src/night.ts) | One workflow per round: scout, lead, jobs, review. One for the report. Each agent is an Omega `tool`. |
| `AgentWorkflowRunner` with `OmegaRuntime`, `ProviderRegistry`, `ToolRegistry` | [`src/night.ts`](src/night.ts) | Runs each round. A checkpoint is saved on every `workflow.checkpointed` event ([`src/checkpoint.ts`](src/checkpoint.ts)), and `runner.resume` goes on from it after a kill. |
| `FileOmegaDurableTaskJournalStore` | [`src/night.ts`](src/night.ts) | The durable journal of the night: `runs/<night>/journal.jsonl`. |
| `FileTraceSink`, `InMemoryTraceSink` | [`src/night.ts`](src/night.ts), [`src/agents/reviewer.ts`](src/agents/reviewer.ts) | The trace of every step: `runs/<night>/trace.json`. |
| `CommandSubagentRunner`, `createShellSubagentProfile`, `LocalSandbox` | [`src/agents/jobs.ts`](src/agents/jobs.ts), [`src/agents/reviewer.ts`](src/agents/reviewer.ts) | Tirion runs as an Omega sub-agent, inside a sandbox rooted at the fork or at the review worktree. |

### Tirion

- **Fixer:** `tirion --prompt @<job prompt> --format result-json` in the fork, with the local model, and `--resume <session>` when it needs more turns.
- **Reviewer:** a second Tirion session reads the whole repository at the pull request's commit and answers `MERGE` or `KEEP`.
- **Builder:** Tirion also built NightTrace itself. It wrote the changes into this repository from detailed specs, and every change went through tests and the SonarQube gate.

### SonarQube Cloud

- The Scout reads the issues through the SonarCloud API. The morning report counts them.
- The Checker waits until SonarCloud has analysed the exact commit it pushed before it reads the gate.
- Before any merge, NightTrace asks SonarCloud which commit it analysed. It must be the pull request's latest commit, and the merge uses `gh pr merge --match-head-commit <sha>`, so GitHub refuses the merge if anything was pushed after the check ([`src/exact-sha.ts`](src/exact-sha.ts)).
- NightTrace's own `main` passes the quality gate (see the badge above). Every pull request to this repository waited for the gate on its exact commit before it was merged.

## Safety: why we let it merge

A night only merges a pull request when all of these pass:

1. **Only our forks.** NightTrace works only on repositories in `ALLOWED_FORKS` ([`src/tools.ts`](src/tools.ts)), never on the upstream repository.
2. **Only `lib/` and `test/`.** Anything else goes to the "Needs a person" list.
3. **The guard and the Reviewer refuse cheating fixes:** deleted test files, fewer test cases, changes that only add comments, assertions that are always true (such as `assert.ok(true)`), package "updates" that move to a lower version, and packages that need a newer Node than the project supports. The guard runs before the push.
4. **Tests pass 3 times in a row.**
5. **The SonarQube gate passes on the pull request's latest commit**, and only that commit is merged.
6. **Merging is opt-in, and low risk only.** NightTrace merges only with `AUTO_MERGE=low-risk`; without it, the Checker and the Reviewer leave every pull request for a person. Even then, a fix with a risk score over 40 waits for a person. Our nights use `low-risk`.
7. **The Reviewer agrees** after it reads the whole repository.
8. **One night at a time.** A lock file holds the running night's process id ([`src/lock.ts`](src/lock.ts)).

Each morning report has a **Safety checks** section that lists what these checks stopped that night.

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

A night always goes on from its last finished step. If the kill hits Tirion in the middle of a fix, the fix step runs again on the same branch with a new Tirion session, because a session id is saved only when a Tirion run ends. The branch and the pull request are reused, so a job never gets a second branch or pull request, and the tests, the guard and the gate still run after the fix.

**Night 2, 20 Dec** ([`runs/night2-plug.log`](runs/night2-plug.log), [`runs/night2-watch.log`](runs/night2-watch.log)):

| Time (IST) | What happened |
|---|---|
| 11:33:30 | Night started on the ws fork |
| 14:03:29 | `PLUG PULLED: sent SIGKILL to process group 4007888` |
| 14:04:01 | The runner started the night again (start 2) |
| 14:04:08 | `skip sonar-AaKRuWTffV6pZh3am3Wc (done: ready-for-review)` and 9 more lines like it: every finished job was skipped, and no pull request was opened twice |

Honest limits: by 14:03 night 2 had already finished all its safe work, so the kill hit a night that was waiting. Night 3 is set to kill the night while Tirion is fixing a job. Night 2 also counted its rounds from 1 again after the restart; since [PR #19](https://github.com/vitatAkhil/nighttrace/pull/19) a restarted night keeps its round number too.

### Try it yourself

1. Start a short night: `NIGHT_NAME=plugtest npm run night -- --target <path to your fork> --until +40m`
2. Wait until `runs/night-shift.log` shows a `Fixer:` line.
3. Pull the plug: close the terminal, or run `pkill -9 -f dist/cli.js`.
4. Run the same command again, with the same `NIGHT_NAME`.
5. Read `runs/night-shift.log`: it says where it resumed (`resumed at round N, step <step>` or `start 2 of this night`) and skips the finished jobs (`skip <job-id> (done: ...)`). The morning report lists both starts.

`scripts/run-night.sh` can also do it for you during a real night: `PLUG_TEST_MINUTES=20 bash scripts/run-night.sh <path to your fork>` kills the night 20 minutes in, while Tirion is fixing a job, and starts it again.

## Run it yourself

You need Linux or WSL2 (we used Ubuntu on WSL2), Node.js 22.18 or newer, git, the [GitHub CLI](https://cli.github.com/) logged in, [Ollama](https://ollama.com/) with `ollama pull qwen3-coder`, and the Tirion CLI on your `PATH`.

1. Fork a JavaScript repository that has `lib/`, `test/` and a working `npm test`, and clone your fork.
2. Add the fork to [SonarQube Cloud](https://sonarcloud.io/) with automatic analysis.
3. Add the fork to `ALLOWED_FORKS` in [`src/tools.ts`](src/tools.ts). NightTrace refuses any other repository.
4. Set up NightTrace:
   ```bash
   git clone https://github.com/vitatAkhil/nighttrace && cd nighttrace
   npm install && npm run build
   cp .env.example .env   # set TARGET_REPO, SONAR_PROJECT_KEY, and AUTO_MERGE=low-risk to let it merge
   ```
5. Run a night: `NIGHT_NAME=night1 bash scripts/run-night.sh <path to your fork>`. It runs until 07:00 and at least 6 h 10 min, restarts the night if it stops (at most 6 starts), and logs every start to `runs/<night>-watch.log`.
6. In the morning, read `runs/<night>/morning-report.md`, or the issue on your fork.

| Setting | Default | What it does |
|---|---|---|
| `TARGET_REPO` | | Your fork, such as `you/winston` |
| `SONAR_PROJECT_KEY` | | The fork's SonarCloud project key |
| `SONAR_TOKEN` | empty | Needed only for a private SonarCloud project |
| `MODEL_NAME` | | The Ollama model Tirion uses. Our nights used `qwen3-coder:latest` |
| `NIGHT_STOP` | `07:00` | Stop time in `NIGHT_TZ` (default `Asia/Kolkata`) |
| `NIGHT_LAST_JOB` | one hour before the stop | No new jobs after this time |
| `AUTO_MERGE` | `off` | `low-risk` lets the Checker and the Reviewer merge low-risk fixes. Our nights use `low-risk` |
| `NIGHT_MAX_WAITING_PRS` | `20` | Stop opening pull requests when this many wait for a person |
| `NIGHT_REPORT_ISSUE` | off | `on` opens the morning report as an issue on the fork |
| `PLUG_TEST_MINUTES` | | With `scripts/run-night.sh`: run the pull-the-plug test after this many minutes |

## What the nights taught us

**Night 1** ran on our Express fork for 6.2 hours, and the Reviewer merged 13 pull requests. In the morning we checked every one of them. Among the mistakes:

- [PR #23](https://github.com/vitatAkhil/express/pull/23) moved the `accepts` package down from 2.0.0 to 1.3.9, because npm's `latest` tag pointed to the older version.
- [PR #13](https://github.com/vitatAkhil/express/pull/13) only added a comment, so the SonarQube issue stayed open.
- Three pull requests fixed the same rule in the same file.

Tirion fixed NightTrace before night 2 ([PR #15](https://github.com/vitatAkhil/nighttrace/pull/15)): the Lead skips downgrades and makes one job per rule per file, the Reviewer closes comment-only changes and downgrades, and the report counts every merge.

**Night 2** ran on the ws fork. The local model "fixed" an "add an assertion" issue with `assert.ok(true)`, and it was merged ([ws PR #7](https://github.com/vitatAkhil/ws/pull/7)). An assertion that can never fail hides the issue without testing anything. Now the guard and the Reviewer refuse assertions that are always true, and that SonarQube rule goes to a person ([PR #17](https://github.com/vitatAkhil/nighttrace/pull/17)). Night 2's report also said "Hours worked: 0.1", because after the restart it counted only from the last start. Now it counts from the first start and lists every start ([PR #19](https://github.com/vitatAkhil/nighttrace/pull/19)).

## Honest limits

- The local model makes mistakes. The guard, the tests, the gate and the Reviewer catch most of them, but night 1 shows they did not catch everything at first. Each mistake became a new check.
- Mature projects have few issues that a bot should fix. Most open issues in them need a person: `http` URLs in tests, hard-coded IP addresses, or assertions that SonarQube cannot see (131 of winston's 140 issues). NightTrace lists them instead of faking fixes, so a night often runs out of safe work in one or two hours and then re-checks every 30 minutes.
- NightTrace works on JavaScript and TypeScript repositories with `npm test`, and only changes `lib/` and `test/`.
- Night 2's pull-the-plug kill hit a waiting night, not a fix in progress. Night 3 tests the harder case.
- After a kill in the middle of a fix, the fix starts again with a new Tirion session; the killed session is not continued.

## Project structure

```
nighttrace/
├── src/
│   ├── cli.ts              start, preflight checks, one-night lock
│   ├── night.ts            Omega workflows, rounds, resume, idle re-checks
│   ├── agents/             scout.ts, lead.ts, jobs.ts (Fixer and Checker), reviewer.ts, report.ts
│   ├── checkpoint.ts       saves Omega checkpoints
│   ├── starts.ts           every start of a night
│   ├── exact-sha.ts        exact-commit checks before a merge
│   ├── fake-assert.ts      finds assertions that are always true
│   ├── lock.ts             one night at a time
│   ├── morning.ts          safety-check lines, morning report issue
│   └── publish.ts          checks a night's files for secrets before they are committed
├── scripts/
│   ├── run-night.sh        the runner our nights use
│   └── pull-the-plug.sh    kills a running night with SIGKILL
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