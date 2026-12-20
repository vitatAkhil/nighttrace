/**
 * The auto-merge setting. NightTrace merges a pull request only with AUTO_MERGE=low-risk.
 * Any other value, or no value, means off: the Checker and the Reviewer then leave every
 * pull request for a person. Merging is something a team turns on, not something it must turn off.
 */
export type AutoMerge = "low-risk" | "off";

export function autoMergeMode(value: string | undefined = process.env.AUTO_MERGE): AutoMerge {
	return value?.trim() === "low-risk" ? "low-risk" : "off";
}