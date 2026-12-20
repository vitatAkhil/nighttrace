# Morning Report

While you slept: 5 merged, 3 wait for you, 13 gave up
Hours worked: 6.2

## Waits for you

- [PR #26](https://github.com/vitatAkhil/express/pull/26): risk 50 — risk score too high or auto-merge off
- [PR #24](https://github.com/vitatAkhil/express/pull/24): risk 50 — risk score too high or auto-merge off
- [PR #22](https://github.com/vitatAkhil/express/pull/22): risk 50 — risk score too high or auto-merge off

## Merged

- [PR #23](https://github.com/vitatAkhil/express/pull/23): Update accepts from 2.0.0 to 1.3.9 — tests: 3/3 passed, gate: ok
- [PR #21](https://github.com/vitatAkhil/express/pull/21): Update supertest from 6.3.4 to 7.3.2 — tests: 3/3 passed, gate: ok
- [PR #25](https://github.com/vitatAkhil/express/pull/25): Fix SonarQube BUG (CRITICAL): Provide a compare function that depends on "String.localeCompare", to reliably sort elements alphabetically. — tests: 3/3 passed, gate: ok
- [PR #27](https://github.com/vitatAkhil/express/pull/27): Fix SonarQube BUG (CRITICAL): Provide a compare function that depends on "String.localeCompare", to reliably sort elements alphabetically. — tests: 3/3 passed, gate: ok
- [PR #28](https://github.com/vitatAkhil/express/pull/28): Fix SonarQube BUG (CRITICAL): Provide a compare function that depends on "String.localeCompare", to reliably sort elements alphabetically. — tests: 3/3 passed, gate: ok

## No change made

- Fix SonarQube BUG (MAJOR): Either remove this useless object instantiation of "View" or use it.: Tirion made no change; the SonarQube issue stays open

## What went wrong

- **pkg-content-disposition**: gave-up: content-disposition@3.1.0 needs Node 22+, but the project supports Node 18
- **pkg-content-type**: gave-up: content-type@3.1.1 needs Node 22+, but the project supports Node 18
- **pkg-cookie**: gave-up: cookie@2.0.2 needs Node 22+, but the project supports Node 18
- **pkg-encodeurl**: gave-up: encodeurl@3.0.1 needs Node 22+, but the project supports Node 18
- **pkg-eslint**: gave-up: eslint@10.17.0 needs Node 20+, but the project supports Node 18
- **pkg-etag**: gave-up: etag@2.0.0 needs Node 22+, but the project supports Node 18
- **pkg-fresh**: gave-up: fresh@3.0.0 needs Node 22+, but the project supports Node 18
- **pkg-marked**: gave-up: marked@18.4.2 needs Node 20+, but the project supports Node 18
- **pkg-mocha**: gave-up: mocha@12.0.3 needs Node 20+, but the project supports Node 18
- **pkg-range-parser**: gave-up: range-parser@2.0.0 needs Node 22+, but the project supports Node 18
- **pkg-statuses**: gave-up: statuses@3.0.0 needs Node 22+, but the project supports Node 18
- **pkg-type-is**: gave-up: type-is@3.0.0 needs Node 22+, but the project supports Node 18
- **pkg-vary**: gave-up: vary@2.0.0 needs Node 22+, but the project supports Node 18

## Needs a person

- package.json: Dependency versions are not predictable if the lock file (package-lock.json, npm-shrinkwrap.json, bun.lock, bun.lockb, pnpm-lock.yaml or yarn.lock) is missing.
- .github/workflows/npm-publish.yml: Using dependencies without locking resolved versions is security-sensitive.
- examples/search/index.js: Promises must be awaited, end with a call to .catch, end with a call to .then with a rejection handler or be explicitly marked as ignored with the `void` operator.
- .github/workflows/ci.yml: Using dependencies without locking resolved versions is security-sensitive.
- .github/workflows/scorecard.yml: Replace "read-all" with specific permissions (e.g., "contents: read").
- .github/workflows/ci.yml: Using dependencies without locking resolved versions is security-sensitive.
- .github/workflows/legacy.yml: Using dependencies without locking resolved versions is security-sensitive.
- test/res.location.js: Using http protocol is insecure. Use https instead. (review it in SonarQube)
- test/res.location.js: Using http protocol is insecure. Use https instead. (review it in SonarQube)
- test/res.location.js: Using http protocol is insecure. Use https instead. (review it in SonarQube)
- test/res.location.js: Using http protocol is insecure. Use https instead. (review it in SonarQube)
- test/res.location.js: Using http protocol is insecure. Use https instead. (review it in SonarQube)
- test/res.location.js: Using http protocol is insecure. Use https instead. (review it in SonarQube)
- test/res.location.js: Using http protocol is insecure. Use https instead. (review it in SonarQube)
- test/res.location.js: Using http protocol is insecure. Use https instead. (review it in SonarQube)
- test/res.location.js: Using http protocol is insecure. Use https instead. (review it in SonarQube)
- test/res.location.js: Using http protocol is insecure. Use https instead. (review it in SonarQube)
- test/res.location.js: Using http protocol is insecure. Use https instead. (review it in SonarQube)
- test/res.location.js: Using http protocol is insecure. Use https instead. (review it in SonarQube)
- examples/search/public/index.html: Missing generic font family
- examples/search/public/index.html: Add an "id" attribute to this input field and associate it with a label.
- examples/markdown/index.js: Simplify this regular expression to reduce its runtime, as it has super-linear performance due to backtracking.
- test/res.location.js: Using http protocol is insecure. Use https instead. (review it in SonarQube)
- test/res.redirect.js: Using http protocol is insecure. Use https instead. (review it in SonarQube)
- test/res.redirect.js: Using http protocol is insecure. Use https instead. (review it in SonarQube)
- test/res.redirect.js: Using http protocol is insecure. Use https instead. (review it in SonarQube)
- test/res.redirect.js: Using http protocol is insecure. Use https instead. (review it in SonarQube)
- test/res.redirect.js: Using http protocol is insecure. Use https instead. (review it in SonarQube)
- test/res.redirect.js: Using http protocol is insecure. Use https instead. (review it in SonarQube)
- test/res.redirect.js: Using http protocol is insecure. Use https instead. (review it in SonarQube)
- test/res.redirect.js: Using http protocol is insecure. Use https instead. (review it in SonarQube)
- examples/session/index.js: Revoke and change this password, as it is compromised.
- examples/session/redis.js: Revoke and change this password, as it is compromised.
- examples/resource/index.js: Prefer `Number.parseInt` over `parseInt`.
- test/res.redirect.js: Using http protocol is insecure. Use https instead. (review it in SonarQube)
- test/res.redirect.js: Using http protocol is insecure. Use https instead. (review it in SonarQube)
- examples/params/index.js: Prefer `Number.parseInt` over `parseInt`.
- examples/params/index.js: Prefer `Number.isNaN` over `isNaN`.
- examples/resource/index.js: Prefer `Number.parseInt` over `parseInt`.
- examples/resource/index.js: Prefer `Number.parseInt` over `parseInt`.
- examples/view-constructor/index.js: Simplify this regular expression to reduce its runtime, as it has super-linear performance due to backtracking.
- test/res.location.js: Using http protocol is insecure. Use https instead. (review it in SonarQube)
- test/req.get.js: Using http protocol is insecure. Use https instead. (review it in SonarQube)
- test/res.redirect.js: Using http protocol is insecure. Use https instead. (review it in SonarQube)
- test/req.get.js: Using http protocol is insecure. Use https instead. (review it in SonarQube)
- test/res.redirect.js: Using http protocol is insecure. Use https instead. (review it in SonarQube)
- test/res.redirect.js: Using http protocol is insecure. Use https instead. (review it in SonarQube)
- test/res.redirect.js: Using http protocol is insecure. Use https instead. (review it in SonarQube)
- test/res.redirect.js: Using http protocol is insecure. Use https instead. (review it in SonarQube)
- test/res.redirect.js: Using http protocol is insecure. Use https instead. (review it in SonarQube)

NightTrace only changes lib/ and test/, so it skips these.

## Numbers

- Rounds: 11
- Jobs tried: 22
- Total Tirion rounds: 15
- Total Tirion time: time not recorded
- Open SonarQube issues (start): 57
- Model: local — $0: qwen3-coder:latest on this computer's GPU

## Next night

- pkg-content-disposition: gave up (gave-up: content-disposition@3.1.0 needs Node 22+, but the project supports Node 18)
- pkg-content-type: gave up (gave-up: content-type@3.1.1 needs Node 22+, but the project supports Node 18)
- pkg-cookie: gave up (gave-up: cookie@2.0.2 needs Node 22+, but the project supports Node 18)
- pkg-encodeurl: gave up (gave-up: encodeurl@3.0.1 needs Node 22+, but the project supports Node 18)
- pkg-eslint: gave up (gave-up: eslint@10.17.0 needs Node 20+, but the project supports Node 18)
- pkg-etag: gave up (gave-up: etag@2.0.0 needs Node 22+, but the project supports Node 18)
- pkg-fresh: gave up (gave-up: fresh@3.0.0 needs Node 22+, but the project supports Node 18)
- pkg-marked: gave up (gave-up: marked@18.4.2 needs Node 20+, but the project supports Node 18)
- pkg-mocha: gave up (gave-up: mocha@12.0.3 needs Node 20+, but the project supports Node 18)
- pkg-range-parser: gave up (gave-up: range-parser@2.0.0 needs Node 22+, but the project supports Node 18)
- pkg-statuses: gave up (gave-up: statuses@3.0.0 needs Node 22+, but the project supports Node 18)
- pkg-type-is: gave up (gave-up: type-is@3.0.0 needs Node 22+, but the project supports Node 18)
- pkg-vary: gave up (gave-up: vary@2.0.0 needs Node 22+, but the project supports Node 18)
