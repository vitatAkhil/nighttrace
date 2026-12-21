/**
 * Scope: the files NightTrace may change, in any JavaScript or TypeScript repository.
 * In scope: JavaScript and TypeScript code inside a folder (lib/, src/, test/, bin/, ...), and every file in lib/ and test/.
 * Never: files at the top of the repository (package.json, eslint.config.js, gulpfile.js, ...), files and folders
 * whose names start with a dot (.github/, .eslintrc.js), config files, dependencies, build output and type declarations.
 */

/** Folders that hold dependencies or build output. */
const NEVER_DIRS = ["node_modules", "dist", "build", "coverage", "vendor"];

/** Endings of JavaScript and TypeScript code files. */
const CODE_ENDINGS = [".js", ".mjs", ".cjs", ".ts", ".mts", ".cts", ".jsx", ".tsx"];

/** True when NightTrace may change this file: a path from the top of the repository, with "/" between folders. */
export function isInScope(file?: string): boolean {
	if (!file?.includes("/")) return false;
	const parts = file.split("/");
	const name = parts.at(-1) ?? "";
	const dirs = parts.slice(0, -1);
	if (dirs.some((dir) => dir.startsWith(".") || NEVER_DIRS.includes(dir))) return false;
	if (name.startsWith(".") || name.includes(".config.") || name.endsWith(".min.js") || name.endsWith(".d.ts")) return false;
	if (dirs[0] === "lib" || dirs[0] === "test") return true;
	return CODE_ENDINGS.some((ending) => name.endsWith(ending));
}