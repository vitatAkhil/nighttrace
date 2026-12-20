import { test } from "node:test";
import assert from "node:assert";
import { shaMismatch, sonarAnalysedSha, mergeArgs } from "../dist/exact-sha.js";

const HEAD = "1712ac657b91bb60f533c61811b7ec84103d53bc";
const OLDER = "db27cf9fd50806e08cb082709c014c8aa5fab8a7";

test("shaMismatch passes only when SonarQube analysed the PR's latest commit", () => {
	assert.strictEqual(shaMismatch(HEAD, HEAD), undefined);
	assert.match(shaMismatch(HEAD, OLDER) ?? "", /analysed commit db27cf9, but the PR's latest commit is 1712ac6/);
	assert.match(shaMismatch(HEAD, "") ?? "", /has not analysed/);
	assert.match(shaMismatch("", HEAD) ?? "", /did not give/);
});

test("sonarAnalysedSha reads the commit of the right pull request", async () => {
	const body = { pullRequests: [{ key: "4", commit: { sha: OLDER } }, { key: "5", commit: { sha: HEAD } }] };
	const fake = (async () => new Response(JSON.stringify(body))) as unknown as typeof fetch;
	assert.strictEqual(await sonarAnalysedSha("p", 5, fake), HEAD);
	assert.strictEqual(await sonarAnalysedSha("p", 6, fake), "");
});

test("sonarAnalysedSha gives an empty answer when SonarCloud cannot be asked", async () => {
	const down = (async () => {
		throw new Error("offline");
	}) as unknown as typeof fetch;
	const notFound = (async () => new Response("{}", { status: 404 })) as unknown as typeof fetch;
	assert.strictEqual(await sonarAnalysedSha("p", 5, down), "");
	assert.strictEqual(await sonarAnalysedSha("p", 5, notFound), "");
});

test("mergeArgs merges only the given commit", () => {
	assert.deepStrictEqual(mergeArgs(5, "vitatAkhil/ws", HEAD), [
		"pr", "merge", "5", "--squash", "--delete-branch", "--match-head-commit", HEAD, "--repo", "vitatAkhil/ws",
	]);
});