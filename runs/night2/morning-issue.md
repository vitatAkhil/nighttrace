While you slept: 6 merged, 1 wait for you, 3 gave up
Hours worked: 0.1

## Waits for you

- [PR #5](https://github.com/vitatAkhil/ws/pull/5): risk 50 — risk score too high or auto-merge off

## Merged

- [PR #6](https://github.com/vitatAkhil/ws/pull/6): Fix SonarQube CODE_SMELL (BLOCKER): Add at least one assertion to this test case. — tests: 3/3 passed, gate: ok
- [PR #2](https://github.com/vitatAkhil/ws/pull/2): Fix SonarQube CODE_SMELL (MINOR): Prefer `Number.parseInt` over `parseInt`. — tests: 3/3 passed, gate: ok
- [PR #7](https://github.com/vitatAkhil/ws/pull/7): Fix SonarQube CODE_SMELL (BLOCKER): Add at least one assertion to this test case. — tests: 3/3 passed, gate: ok
- [PR #1](https://github.com/vitatAkhil/ws/pull/1): Fix SonarQube CODE_SMELL (MINOR): Prefer `Number.parseInt` over `parseInt`. — tests: 3/3 passed, gate: ok
- [PR #4](https://github.com/vitatAkhil/ws/pull/4): Fix SonarQube CODE_SMELL (MAJOR): Use `Math.trunc` instead of `| 0`. — tests: 3/3 passed, gate: ok
- [PR #3](https://github.com/vitatAkhil/ws/pull/3): Fix SonarQube CODE_SMELL (MAJOR): Use `Math.trunc` instead of `| 0`. — tests: 3/3 passed, gate: ok

## What went wrong

- **pkg-mocha**: gave-up: mocha@12.0.3 needs Node 20+, but the project supports Node 10
- **pkg-nyc**: gave-up: nyc@18.0.0 needs Node 20+, but the project supports Node 10
- **sonar-AaKRuWW2fV6pZh3am3Wv**: tests fail

## Needs a person

- package.json: Dependency versions are not predictable if the lock file (package-lock.json, npm-shrinkwrap.json, bun.lock, bun.lockb, pnpm-lock.yaml or yarn.lock) is missing.
- examples/express-session-parse/package.json: Dependency versions are not predictable if the lock file (package-lock.json, npm-shrinkwrap.json, bun.lock, bun.lockb, pnpm-lock.yaml or yarn.lock) is missing.
- .github/workflows/ci.yml: Use full commit SHA hash for this dependency.
- test/websocket.integration.js: Using ws protocol is insecure. Use wss instead. (review it in SonarQube)
- .github/workflows/ci.yml: Omitting "--ignore-scripts" allows lifecycle scripts to run during package installation.
- .github/workflows/ci.yml: Using dependencies without locking resolved versions is security-sensitive.
- examples/server-stats/package.json: Dependency versions are not predictable if the lock file (package-lock.json, npm-shrinkwrap.json, bun.lock, bun.lockb, pnpm-lock.yaml or yarn.lock) is missing.
- lib/websocket-server.js: Make sure this weak hash algorithm is not used in a sensitive context here. (review it in SonarQube)
- lib/websocket.js: Make sure this weak hash algorithm is not used in a sensitive context here. (review it in SonarQube)
- bench/speed.js: Use `Math.trunc` instead of `~~`.
- bench/speed.js: Make sure that using this pseudorandom number generator is safe here.

NightTrace only changes lib/ and test/, so it skips these.

## Numbers

- Rounds: 1
- Jobs tried: 10
- Total Tirion rounds: 10
- Total Tirion time: time not recorded
- Open SonarQube issues (start): 26
- Model: local — $0: qwen3-coder:latest on this computer's GPU

## Next night

- pkg-mocha: gave up (gave-up: mocha@12.0.3 needs Node 20+, but the project supports Node 10)
- pkg-nyc: gave up (gave-up: nyc@18.0.0 needs Node 20+, but the project supports Node 10)
- sonar-AaKRuWW2fV6pZh3am3Wv: gave up (tests fail)


---
Written by NightTrace at the end of night2. The numbers come from saved job state, not from a model. Full report: runs/night2/morning-report.md