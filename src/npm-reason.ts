/**
 * Why npm refused to install a package, in one line, from npm's own output.
 *
 * Night 5 gave up on two package updates with the words "npm install failed" and nothing more. npm had said why:
 * @babel/cli 8 needs @babel/core 8 as a peer, and the project has @babel/core 7. The person who reads the
 * Morning Brief should not have to run npm again to learn that.
 *
 * Every reason starts with "npm install failed", so the Brief still counts these jobs as "failed to install"
 * and the Lead still does not remember them as a lasting give-up.
 */
const LINE_BREAK = String.fromCharCode(10);
const QUOTE = String.fromCharCode(34);

/** npm's lines without its "npm error" or "npm ERR!" in front. */
function plainLines(output: string): string[] {
	return output.split(LINE_BREAK).map((line) => {
		const text = line.trim();
		for (const front of ["npm error", "npm ERR!"]) if (text.startsWith(front)) return text.slice(front.length).trim();
		return text;
	});
}

/**
 * The reason for a failed "npm install <wanted>":
 *   - a peer conflict (ERESOLVE): what the package needs and what the project has
 *   - any other npm error: its code, such as E404 or ETARGET
 *   - no npm output to read: only "npm install failed"
 */
export function npmReason(output: string, wanted: string): string {
	const lines = plainLines(output);
	const peer = lines.find((line) => line.startsWith("peer "));
	if (output.includes("ERESOLVE") && peer) {
		const needs = peer.slice("peer ".length).split(" from ")[0].split(QUOTE).join("");
		const found = lines.find((line) => line.startsWith("Found: "));
		const has = found ? `, but the project has ${found.slice("Found: ".length)}` : "";
		return `npm install failed: ${wanted} needs ${needs}${has}`;
	}
	const code = lines.find((line) => line.startsWith("code "));
	return code ? `npm install failed (${code.slice("code ".length)})` : "npm install failed";
}