/**
 * Who may do what: an Omega access policy for the agents, and Omega's audit log of every decision.
 *
 * Each agent has one role. The policy grants a role its outside actions and denies everything else:
 *
 *   Fixer     may change a job branch, and nothing else
 *   Checker   may push a job branch, and open or merge a pull request
 *   Reviewer  may merge a pull request
 *   Auditor   may push a revert branch and open a pull request for it, and may never merge
 *
 * Before one of these actions the night asks allowed(). Omega's authorizeOmegaOperation decides from the policy,
 * and the decision is written to runs/<night>/audit.json with Omega's FileOmegaAuditLogStore: each entry holds
 * the hash of the entry before it, so a changed or removed entry breaks the chain, and npm run verify finds it.
 *
 * A denied action is not done. A decision that cannot be written is still obeyed, and the night log says so.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { authorizeOmegaOperation, FileOmegaAuditLogStore, verifyOmegaAuditLogChain, type OmegaAccessPolicy, type OmegaAuditLogEntry } from "@future-agi/omega-core";
import { appendLog } from "./log.js";

/** The audit log of one night, in the night's folder. */
export const AUDIT_FILE = "audit.json";

/** The agents that act outside the night's own folder. */
export type Actor = "Fixer" | "Checker" | "Reviewer" | "Auditor";

/** Everything not granted here is denied. */
export const ACCESS_POLICY: OmegaAccessPolicy = {
	defaultDecision: "deny",
	roles: [
		{ role: "fixer", grants: [{ resource: "branch", actions: ["change"] }] },
		{ role: "checker", grants: [{ resource: "branch", actions: ["push"] }, { resource: "pull-request", actions: ["open", "merge"] }] },
		{ role: "reviewer", grants: [{ resource: "pull-request", actions: ["merge"] }] },
		{ role: "auditor", grants: [{ resource: "branch", actions: ["push"] }, { resource: "pull-request", actions: ["open"] }] },
	],
};

/** One decision, as verify and the tests read it. */
export interface Decision {
	actor: string;
	action: string;
	resource: string;
	id: string;
	decision: string;
	job: string;
}

const stores = new Map<string, FileOmegaAuditLogStore>();

/** One store per night, so that every entry of this process goes into one chain. */
function auditStore(nightDir: string): FileOmegaAuditLogStore {
	const file = join(nightDir, AUDIT_FILE);
	const held = stores.get(file);
	if (held) return held;
	const store = new FileOmegaAuditLogStore(file);
	stores.set(file, store);
	return store;
}

/** Omega's decision for one action of one agent. It writes nothing. */
export function decide(actor: Actor, action: string, resource: string, id: string, job: string) {
	return authorizeOmegaOperation({ id: actor, roles: [actor.toLowerCase()] }, { action, resource, resourceId: id }, ACCESS_POLICY, { metadata: { job } });
}

/**
 * May this agent do this action? The decision is written to the night's audit log first.
 * False means: do not do it.
 */
export async function allowed(nightDir: string, actor: Actor, action: string, resource: string, id: string, job: string): Promise<boolean> {
	const decision = decide(actor, action, resource, id, job);
	try {
		await auditStore(nightDir).record(decision);
	} catch (error) {
		await appendLog("NightTrace", `the audit log could not be written: ${error instanceof Error ? error.message : String(error)}`);
	}
	if (decision.decision !== "allow") await appendLog(actor, `${job}: not allowed to ${action} ${resource} ${id} (Omega access policy: ${decision.reasons.join("; ")})`);
	return decision.decision === "allow";
}

/** The entries of a night's audit log, in the order of the chain. An empty list when there is no log. */
export function readAudit(nightDir: string): OmegaAuditLogEntry[] {
	const file = join(nightDir, AUDIT_FILE);
	if (!existsSync(file)) return [];
	return (JSON.parse(readFileSync(file, "utf8")) as { entries?: OmegaAuditLogEntry[] }).entries ?? [];
}

/** The entries as plain decisions. */
export function decisions(entries: OmegaAuditLogEntry[]): Decision[] {
	return entries.map((entry) => ({
		actor: entry.authorization.principalId,
		action: entry.authorization.action,
		resource: entry.authorization.resource,
		id: entry.authorization.resourceId ?? "",
		decision: entry.authorization.decision,
		job: String(entry.authorization.metadata?.job ?? ""),
	}));
}

/** Where the chain breaks, in words, or undefined for a whole chain. */
export function chainBreak(entries: OmegaAuditLogEntry[]): string | undefined {
	const chain = verifyOmegaAuditLogChain(entries);
	return chain.ok ? undefined : (chain.firstBreak?.message ?? "the chain is broken");
}
