/** Version helpers shared by the Lead and the Reviewer. */

/** Major, minor and patch of a version like "^1.3.9" or "2.0.0-beta.1" (a missing part is 0). */
function versionParts(version: string): number[] {
    const parts = (version ?? "").replace(/^[~^=v\s]+/, "").split(/[.+-]/);
    return [0, 1, 2].map((i) => Number.parseInt(parts[i] ?? "", 10) || 0);
}

/** Compare two versions by major, minor and patch: below 0 when a is lower, 0 when they are the same, above 0 when a is higher. */
export function compareVersions(a: string, b: string): number {
    const pa = versionParts(a);
    const pb = versionParts(b);
    for (let i = 0; i < 3; i++) {
        if (pa[i] !== pb[i]) return pa[i] - pb[i];
    }
    return 0;
}