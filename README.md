# NightTrace

NightTrace is an automated agent team that performs routine developer tasks overnight on a target repository.

## Overview

NightTrace consists of six agents (Scout, Lead, Fixer, Checker, Reviewer, Reporter) that work sequentially to:
- Run tests and identify issues
- Prioritize and select jobs for the night
- Implement fixes
- Verify fixes
- Review waiting PRs with a copy of the whole repository: merge what is safe after the tests and the SonarQube gate pass (for each changed test, Tirion writes what it checked before and after), close empty or failed ones and package updates that need a newer Node, and write the reason on each PR
- Create reports and pull requests

## How to Run

1. Clone the repository
2. Install dependencies: `npm install`
3. Set up environment variables in `.env` based on `.env.example`
4. Start a night shift: `npm run night -- --target <path-to-target-repo>`

## Project Structure

```
nighttrace/
├── src/
│   ├── cli.ts
│   ├── agents/<agent>.ts
│   ├── state.ts
│   └── log.ts
├── test/
├── runs/
│   ├── night-shift.log
│   └── <night>/
│       ├── state.json
│       ├── jobs/
│       │   └── <job-id>.json
│       ├── morning-report.md
│       └── morning-report.html
├── package.json
├── tsconfig.json
├── .env.example
└── .devcontainer/
    └── devcontainer.json
```

## How this was built
Built during Night Shift (17-23 Dec 2026), in my own time, with no employer code, data or secrets.
Main build tool: Tirion. Planning help (no code): Claude. Agents: Omega. Checks: SonarQube Cloud. Local model: Ollama.

## Development

### Prerequisites
- Node.js >= 22.18
- TypeScript
- Ollama (for local model)

### Setup
```bash
npm install
```

### Testing
```bash
npm test
```

### Linting
```bash
npm run lint
```

### Building
```bash
npm run build
```

## Pull-the-plug test

NightTrace saves its place after every step. You can stop it at any moment and start it again.

1. Start a night with a name: `NIGHT_NAME=plugtest npm run night -- --target <path-to-your-fork>`
2. Wait until `runs/night-shift.log` shows a job at work (a `Fixer:` line).
3. Pull the plug: press Ctrl+C, close the terminal, or run `pkill -f dist/cli.js`.
4. Run the same command again, with the same `NIGHT_NAME`.
5. Read `runs/night-shift.log`. It says `resumed at round N, step <step>` and `<job-id>: resume at <step>`. Scout and Lead do not run again for that round. Finished jobs are skipped (`skip <job-id> (done: ...)`).

The restarted night keeps the stop time and last-job time from the first start, so it still ends on time.

You can also let `scripts/pull-the-plug.sh` pull the plug during a real night. Start it next to the night, for example `bash scripts/pull-the-plug.sh 90 runs/<night>-plug.log &`. After 90 minutes it waits until Tirion is fixing a job, then kills the night's whole process group with SIGKILL, like a power cut. A watchdog loop that starts the night again brings it back. The log file shows what was running, the kill, and the night log after the restart.