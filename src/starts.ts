/**
 * Night starts: every start of the night process, saved in runs/<night>/starts.json.
 * A night can stop and start again (a crash, a power cut, or the pull-the-plug test).
 * The morning report reads this list, so it counts the whole night and not only the time
 * since the last start, and it shows each start with its time.
 */
import { readState, writeState } from "./state.js";

/** One start of the night process. */
export interface NightStart {
	/** Start time as text, ISO 8601 with the night's time zone. */
	at: string;
	/** Start time in epoch milliseconds. */
	ms: number;
	/** Process id of the night process. */
	pid: number;
}

/** The starts saved for this night, oldest first; an empty list when there are none. */
export function readStarts(nightDir: string): NightStart[] {
	const list = readState<NightStart[]>(`${nightDir}/starts.json`);
	return Array.isArray(list) ? list : [];
}

/** Save one more start for this night and return the whole list. */
export function recordStart(nightDir: string, start: NightStart): NightStart[] {
	const list = [...readStarts(nightDir), start];
	writeState(`${nightDir}/starts.json`, list);
	return list;
}

/** Hours from the first start to nowMs, with one decimal, such as "19.5". */
export function hoursSinceFirstStart(starts: NightStart[], nowMs: number): string {
	const first = starts.length > 0 ? starts[0].ms : nowMs;
	return (Math.max(0, nowMs - first) / 3600000).toFixed(1);
}

/** One report line per start: the first start, then each start after the process stopped. */
export function startLines(starts: NightStart[]): string[] {
	return starts.map((s, i) =>
		i === 0 ? `- ${s.at}: the night started` : `- ${s.at}: started again after the process stopped (restart ${i})`
	);
}