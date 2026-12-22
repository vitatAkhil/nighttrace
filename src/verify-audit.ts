/**
 * npm run verify's check of the audit log: Omega's hash chain, and the merges against it.
 *
 *   - the log can be read and its chain is whole: no entry was changed, removed or put in between
 *   - every entry that allows an action fits the policy as it is today
 *   - a job whose card says merged has an allowed merge in the log
 *
 * The check runs only for a night that has an audit log.
 */
import { ACCESS_POLICY, chainBreak, decisions, readAudit, type Decision } from "./access.js";
import { mergedJobs } from "./verify-effects.js";
import type { Check } from "./verify.js";

/** True when the policy grants this decision's action to this decision's agent. */
export function granted(decision: Decision): boolean {
	const role = ACCESS_POLICY.roles.find((entry) => entry.role === decision.actor.toLowerCase());
	return role?.grants.some((grant) => grant.resource === decision.resource && grant.actions.includes(decision.action)) ?? false;
}

/** What is wrong with the decisions, in words. */
export function auditProblems(all: Decision[], merged: string[]): string[] {
	const problems: string[] = [];
	for (const decision of all) {
		if (decision.decision === "allow" && !granted(decision)) problems.push(`${decision.actor} was allowed to ${decision.action} a ${decision.resource}, which the policy does not grant`);
	}
	for (const job of merged) {
		if (!all.some((decision) => decision.job === job && decision.action === "merge" && decision.decision === "allow")) problems.push(`${job} is merged on its card, and the audit log has no allowed merge for it`);
	}
	return problems;
}

/** The check "Omega audit". */
export function checkAudit(night: string, nightDir: string): Check {
	let all: Decision[];
	let broken: string | undefined;
	try {
		const entries = readAudit(nightDir);
		broken = chainBreak(entries);
		all = decisions(entries);
	} catch (error) {
		return { night, name: "Omega audit", result: "FAIL", detail: `the audit log cannot be read: ${error instanceof Error ? error.message : String(error)}` };
	}
	const merged = mergedJobs(nightDir);
	const problems = [...(broken ? [`the hash chain is broken: ${broken}`] : []), ...auditProblems(all, merged)];
	const denied = all.filter((decision) => decision.decision !== "allow").length;
	const detail = [
		`${all.length} decision(s) of Omega's access policy in one hash chain, ${denied} of them denied`,
		`${merged.length} merged job(s), each with an allowed merge in the log`,
		...problems.slice(0, 5),
	].join("; ");
	return { night, name: "Omega audit", result: problems.length === 0 ? "PASS" : "FAIL", detail };
}
