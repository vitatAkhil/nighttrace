/**
 * What NightTrace remembers across nights, kept in Omega's memory store (FileMemoryStore, runs/memory.json).
 *
 * The Lead asks this memory which jobs an earlier night on the same repository gave up on for a lasting reason.
 * Before it answers, every such give-up on the job cards of the earlier nights is written to the store once,
 * so the memory outlasts the night folders it came from. One record is one give-up: the repository, the job,
 * its title, the night and the reason. The file is not encrypted: it holds no secret, and a person can read it.
 * When the store cannot be read, the job cards alone answer, and the night goes on.
 */
import { FileMemoryStore } from "@future-agi/omega-core";
import { basename, dirname, join } from "node:path";
import { rememberedGiveUps, type Remembered } from "./remembered.js";

export const MEMORY_FILE = "memory.json";
export const GIVE_UP_TAG = "give-up";

/** One give-up as the memory holds it. */
export interface HeldGiveUp extends Remembered {
	jobId: string;
}

/** What the memory answered: the give-ups by job id, how many it holds for the repository, and how many were new. */
export interface Recall {
	giveUps: Map<string, Remembered>;
	held: number;
	added: number;
}

/** The memory file, next to the night folders. */
export function memoryFile(nightDir: string): string {
	return join(dirname(nightDir), MEMORY_FILE);
}

/** The name a repository has in the memory: the folder name of the target, without the path on this computer. */
export function memoryRepo(target: string): string {
	return basename(target);
}

function heldGiveUp(metadata: unknown): HeldGiveUp | undefined {
	const m = (metadata ?? {}) as Partial<HeldGiveUp>;
	const texts = [m.jobId, m.title, m.night, m.reason];
	if (!texts.every((text) => typeof text === "string")) return undefined;
	return { jobId: m.jobId ?? "", title: m.title ?? "", night: m.night ?? "", reason: m.reason ?? "" };
}

const sameGiveUp = (h: HeldGiveUp) => [h.jobId, h.title, h.night].join(" | ");

/** The give-ups Omega's memory holds for the repository, after the ones on the job cards were written to it. */
export async function heldGiveUps(nightDir: string, target: string, fromCards: Map<string, Remembered>): Promise<{ held: HeldGiveUp[]; added: number }> {
	const repo = memoryRepo(target);
	const store = new FileMemoryStore(memoryFile(nightDir), { encryption: false });
	const records = (await store.list("workspace")).filter((record) => record.workspaceId === repo && record.tags.includes(GIVE_UP_TAG));
	const held = records.map((record) => heldGiveUp(record.metadata)).filter((h): h is HeldGiveUp => h !== undefined);
	const known = new Set(held.map(sameGiveUp));
	let added = 0;
	for (const [jobId, giveUp] of fromCards) {
		const next: HeldGiveUp = { jobId, title: giveUp.title, night: giveUp.night, reason: giveUp.reason };
		if (known.has(sameGiveUp(next))) continue;
		await store.put({
			kind: "episodic",
			scope: "workspace",
			workspaceId: repo,
			content: `${next.night} gave up on ${jobId} (${next.title}): ${next.reason}`,
			tags: [GIVE_UP_TAG, jobId],
			importance: 0.8,
			metadata: { ...next },
		});
		held.push(next);
		added += 1;
	}
	return { held, added };
}

/** Ask the memory which jobs an earlier night gave up on. A later night wins. Without a readable store the job cards answer. */
export async function recallGiveUps(nightDir: string, target: string | undefined): Promise<Recall> {
	const fromCards = rememberedGiveUps(nightDir, target);
	if (!target) return { giveUps: fromCards, held: 0, added: 0 };
	try {
		const { held, added } = await heldGiveUps(nightDir, target, fromCards);
		const giveUps = new Map<string, Remembered>();
		for (const h of [...held].sort((a, b) => a.night.localeCompare(b.night))) {
			giveUps.set(h.jobId, { night: h.night, title: h.title, reason: h.reason });
		}
		return { giveUps, held: held.length, added };
	} catch {
		return { giveUps: fromCards, held: 0, added: 0 };
	}
}
