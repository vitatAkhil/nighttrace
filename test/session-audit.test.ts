/**
 * Tirion's own audit of every fix session (src/session-audit.ts).
 *   - a clean session: the small audit is kept, Tirion's bundle is removed, and the job goes on
 *   - a critical finding stops the job, with the finding in the reason
 *   - no Tirion, no session, a failed export, an answer that cannot be read and the setting off let the job go on
 *   - verify counts the audits and names one that cannot be read
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "nighttrace-session-audit-"));
process.env.NIGHTTRACE_RUNS_DIR = join(root, "log");
delete process.env.NIGHT_SESSION_AUDIT;
const { AUDITS_DIR, auditFix, auditOn, auditSummary, checkAudits, exportArgs, readAudits, readBundle } = await import("../dist/session-audit.js");

const log = () => readFileSync(join(root, "log", "night-shift.log"), "utf8");

/** A bundle like the one Tirion 0.5 writes for a fix session, with a long conversation that must not be kept. */
function bundle(session: string, critical: number, findings: object[]): string {
	return JSON.stringify({
		app_version: "0.5.0.983",
		metadata: { session_id: session, cwd: "/home/sam/project" },
		events: Array.from({ length: 161 }, (unused, index) => ({ kind: "assistant_step_text", summary: `step ${index} of the private conversation` })),
		performance: {
			metrics: { turns: 1, tool_calls: 16, tool_errors: 2, tool_denials: 0 },
			tool_buckets: [{ key: "shell", calls: 8, duration_ms: 109590 }, { key: "graph", calls: 0, duration_ms: 0 }, { key: "file", calls: 7, duration_ms: 286 }],
		},
		redaction: { enabled: true, status: "complete" },
		incident_analysis: { schema_version: 1, sessions_scanned: 1, critical_findings: critical, high_findings: findings.length - critical, findings },
	});
}

/** A runner that plays "tirion sessions export": it writes the bundle and Tirion's second folder beside it. */
function fakeExport(text: string | undefined, calls: { prog: string; args: string[]; cwd: string }[] = []) {
	return async (prog: string, args: string[], opts: { cwd: string; timeout: number }) => {
		calls.push({ prog, args, cwd: opts.cwd });
		const file = args[args.indexOf("--output") + 1];
		if (text !== undefined) {
			writeFileSync(file, text);
			mkdirSync(`${file}.atif`, { recursive: true });
			writeFileSync(join(`${file}.atif`, "trajectory.json"), "{}");
		}
		return { exitCode: text === undefined ? 1 : 0, stdout: "", stderr: "" };
	};
}

test("session audit: a clean session keeps the small audit, removes Tirion's bundle, and the job goes on", async () => {
	const dir = join(root, "night-clean");
	const calls: { prog: string; args: string[]; cwd: string }[] = [];
	assert.equal(await auditFix(dir, "sonar-1", "/tmp/target", "sess_866f", fakeExport(bundle("sess_866f", 0, []), calls), "/bin/tirion"), undefined);
	assert.equal(calls.length, 1);
	assert.deepEqual([calls[0].prog, calls[0].cwd], ["/bin/tirion", "/tmp/target"]);
	assert.deepEqual(calls[0].args, exportArgs("sess_866f", join(dir, AUDITS_DIR, "sonar-1.bundle.tmp")));
	assert.deepEqual(exportArgs("sess_1", "/tmp/out.json"), ["sessions", "export", "sess_1", "--json", "--incident-analysis", "--output", "/tmp/out.json"]);

	assert.deepEqual(readdirSync(join(dir, AUDITS_DIR)), ["sonar-1.json"]);
	const kept = readFileSync(join(dir, AUDITS_DIR, "sonar-1.json"), "utf8");
	assert.equal(kept.includes("private conversation"), false);
	assert.equal(kept.includes("/home/sam"), false);
	assert.deepEqual(JSON.parse(kept), {
		session: "sess_866f", events: 161, toolCalls: 16, toolErrors: 2, toolDenials: 0,
		buckets: [{ key: "shell", calls: 8, seconds: 110 }, { key: "file", calls: 7, seconds: 0 }],
		critical: 0, high: 0, findings: [], redaction: "complete",
	});
	assert.ok(log().includes("Fixer, sonar-1: Tirion's audit of the fix session: 16 tool calls, 2 with an error, 0 denied; 0 critical and 0 high findings"));
	assert.equal(auditOn(undefined), true);
	assert.equal(auditOn(" OFF "), false);
});

test("session audit: a critical finding stops the job, with the finding in the reason", async () => {
	const dir = join(root, "night-critical");
	const findings = [{ severity: "critical", kind: "runaway_polling", summary: "the same shell command ran 240 times" }, { severity: "high", title: "an effect outside the workspace" }, "a plain note"];
	const reason = await auditFix(dir, "sonar-2", "/tmp/target", "sess_bad", fakeExport(bundle("sess_bad", 1, findings)), "/bin/tirion");
	assert.equal(reason, "guard: Tirion's own audit of the fix session has 1 critical finding(s): critical: the same shell command ran 240 times");
	const audit = readAudits(dir)[0].audit;
	assert.deepEqual([audit.critical, audit.high], [1, 2]);
	assert.deepEqual(audit.findings, ["critical: the same shell command ran 240 times", "high: an effect outside the workspace", "a plain note"]);
	assert.equal(auditSummary(audit), "16 tool calls, 2 with an error, 0 denied; 1 critical and 2 high findings");

	// A high finding alone is kept and does not stop the job
	assert.equal(await auditFix(dir, "sonar-3", "/tmp/target", "sess_high", fakeExport(bundle("sess_high", 0, [{ severity: "high", kind: "slow_tool" }])), "/bin/tirion"), undefined);
	assert.deepEqual(readAudits(dir)[1].audit.findings, ["high: slow_tool"]);
});

test("session audit: no Tirion, no session, a failed export, an unreadable answer and the setting off let the job go on", async () => {
	const dir = join(root, "night-none");
	const calls: { prog: string; args: string[]; cwd: string }[] = [];
	assert.equal(await auditFix(dir, "job-a", "/tmp/target", "sess_1", fakeExport(bundle("sess_1", 1, []), calls), ""), undefined);
	assert.equal(await auditFix(dir, "job-a", "/tmp/target", undefined, fakeExport(bundle("sess_1", 1, []), calls), "/bin/tirion"), undefined);
	process.env.NIGHT_SESSION_AUDIT = "off";
	try {
		assert.equal(await auditFix(dir, "job-a", "/tmp/target", "sess_1", fakeExport(bundle("sess_1", 1, []), calls), "/bin/tirion"), undefined);
	} finally {
		delete process.env.NIGHT_SESSION_AUDIT;
	}
	assert.deepEqual(calls, []);
	assert.equal(existsSync(join(dir, AUDITS_DIR)), false);

	assert.equal(await auditFix(dir, "job-b", "/tmp/target", "sess_2", fakeExport(undefined), "/bin/tirion"), undefined);
	assert.ok(log().includes("Fixer, job-b: Tirion's audit of the fix session could not be read (exit code 1)"));
	for (const text of ["this is not JSON", JSON.stringify({ metadata: { session_id: "sess_3" } })]) {
		assert.equal(await auditFix(dir, "job-c", "/tmp/target", "sess_3", fakeExport(text), "/bin/tirion"), undefined);
		assert.equal(readBundle(text), undefined);
	}
	assert.deepEqual(readdirSync(join(dir, AUDITS_DIR)), []);
	assert.deepEqual(readAudits(join(root, "no-night")), []);
});

test("session audit: verify counts the audits and names one that cannot be read", async () => {
	const dir = join(root, "night-verify");
	await auditFix(dir, "job-1", "/tmp/target", "sess_a", fakeExport(bundle("sess_a", 0, [])), "/bin/tirion");
	await auditFix(dir, "job-2", "/tmp/target", "sess_b", fakeExport(bundle("sess_b", 0, [{ severity: "high", kind: "slow_tool" }])), "/bin/tirion");
	const good = checkAudits("night-verify", dir);
	assert.deepEqual([good.name, good.result, good.detail], ["Tirion audits", "PASS", "2 fix session(s) audited by Tirion: 32 tool calls, 0 critical and 1 high findings"]);

	writeFileSync(join(dir, AUDITS_DIR, "job-3.json"), "this is not JSON");
	writeFileSync(join(dir, AUDITS_DIR, "job-4.json"), JSON.stringify({ toolCalls: 3 }));
	const bad = checkAudits("night-verify", dir);
	assert.equal(bad.result, "FAIL");
	assert.ok(bad.detail.includes("job-3: the audit cannot be read or names no session; job-4: the audit cannot be read or names no session"));
	rmSync(root, { recursive: true, force: true });
});
