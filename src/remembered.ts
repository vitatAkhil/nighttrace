/**
 * What an earlier night learned, so the next night does not pay for it again.
 *
 * A job that a night gave up on for a lasting reason is left out by the Lead in later nights on the same repository:
 * the reason will not change when the same model tries the same job again. The job comes back by itself when its
 * title changes, for example when a package has a newer version, because the title names the versions.
 * A give-up that says nothing about the job (npm install failed, the target was not clean, a push failed) is not
 * remembered. NIGHT_REMEMBER=off turns this off, and every job is tried again.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/** A give-up reason with one of these texts is about the job itself. */
export const LASTING = ["needs Node", "tests fail", "max rounds reached", "guard:", "no change", "quality gate"];

/** A job an earlier night gave up on. */
export interface Remembered {
	night: string;
	title: string;
	reason: string;
}

interface Card {
	id?: string;
	title?: string;
	status?: string;
	gaveUpReason?: string;
}

/** On unless NIGHT_REMEMBER is off. */
export function rememberOn(setting: string | undefined = process.env.NIGHT_REMEMBER): boolean {
	return setting !== "off";
}

/** True when the reason will still hold in a later night. */
export function lastingReason(reason: string | undefined): boolean {
	return LASTING.some((part) => (reason ?? "").includes(part));
}

function readJson(path: string): unknown {
	try {
		return JSON.parse(readFileSync(path, "utf8"));
	} catch {
		return undefined;
	}
}

/** The give-ups with a lasting reason from the other nights that worked on the same target, by job id. A later night wins. */
export function rememberedGiveUps(nightDir: string, target: string | undefined): Map<string, Remembered> {
	const found = new Map<string, Remembered>();
	const runs = dirname(nightDir);
	if (!target || !existsSync(runs)) return found;
	for (const night of readdirSync(runs).sort((a, b) => a.localeCompare(b))) {
		const jobs = join(runs, night, "jobs");
		const state = readJson(join(runs, night, "state.json")) as { target?: string } | undefined;
		if (night === basename(nightDir) || state?.target !== target || !existsSync(jobs)) continue;
		for (const file of readdirSync(jobs).filter((name) => name.endsWith(".job.json"))) {
			const card = readJson(join(jobs, file)) as Card | undefined;
			if (card?.id && card.title && card.status === "gave-up" && lastingReason(card.gaveUpReason)) {
				found.set(card.id, { night, title: card.title, reason: card.gaveUpReason ?? "" });
			}
		}
	}
	return found;
}

/** Split the candidates into those to try and those an earlier night gave up on (same id and same title). */
export function dropRemembered<T extends { id: string; title: string }>(candidates: T[], remembered: Map<string, Remembered>): { kept: T[]; dropped: (T & Remembered)[] } {
	const kept: T[] = [];
	const dropped: (T & Remembered)[] = [];
	for (const candidate of candidates) {
		const earlier = remembered.get(candidate.id);
		if (earlier?.title === candidate.title) dropped.push({ ...candidate, ...earlier });
		else kept.push(candidate);
	}
	return { kept, dropped };
}
