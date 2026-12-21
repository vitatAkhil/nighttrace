/**
 * Tests for the scope rule (src/scope.ts): the files NightTrace may change, in any JavaScript or TypeScript repository.
 */
import { test } from "node:test";
import assert from "node:assert";
import { isInScope } from "../dist/scope.js";

test("scope: code and tests are in scope, in any folder layout", () => {
	const inScope = ["lib/router/index.js", "src/function/arithmetic/add.js", "test/unit-tests/core/config.test.js",
		"test/fixtures/data.json", "bin/cli.js", "packages/core/src/index.ts", "src/app.tsx", "src/core/config.js"];
	for (const file of inScope) assert.ok(isInScope(file), file);
});

test("scope: settings, CI files, dependencies, build output and type declarations are not", () => {
	const notInScope = [undefined, "", "package.json", "package-lock.json", "eslint.config.js", "gulpfile.js",
		".github/workflows/ci.yml", ".husky/pre-commit", "test/.mocharc.js", "src/.eslintrc.js", "node_modules/a/index.js",
		"dist/math.js", "lib/browser/math.min.js", "types/index.d.ts", "docs/getting_started.md",
		"examples/browser/basic_usage.html", "tools/webpack.config.js"];
	for (const file of notInScope) assert.equal(isInScope(file), false, String(file));
});