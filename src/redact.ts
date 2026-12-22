/**
 * No secret leaves in NightTrace's own words: Omega's secret redaction on everything NightTrace writes or sends.
 *
 * A night runs with a few secrets in its environment (the SonarQube token, the chat webhook, the mail password).
 * A program that fails likes to repeat its command line or its settings in the error, and NightTrace writes such
 * errors into the night log, into pull request comments and into the morning report, which are all public.
 *
 * So every line of the night log, every pull request text and comment, the morning report and the Morning Brief
 * pass through redact() first. It uses Omega's redactSecretsInText, which knows the shapes of GitHub tokens, bearer
 * headers, NAME=value settings with a secret name, and logins inside a URL. NightTrace adds two things Omega's rules
 * cannot know: the values of this night's own secrets, taken from the environment and the .env file by their names,
 * and three more shapes (a SonarQube token, a Slack webhook address, an npm token).
 *
 * npm run verify reads every run file of a night again and fails when redaction would still change one.
 * There is no setting to turn this off.
 */
import { redactSecretsInText } from "@future-agi/omega-core";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Check } from "./verify.js";

/** What a secret is replaced with. */
export const REDACTED = "[redacted]";

const LINE_BREAK = String.fromCharCode(10);
/** A setting whose name ends like this holds a secret. SONAR_PROJECT_KEY and the like do not. */
const SECRET_NAME = /(TOKEN|SECRET|PASSWORD|WEBHOOK_URL|API_KEY)$/;
/** A shorter value is not looked for: it would also be found inside ordinary words. */
const MIN_LENGTH = 8;
/** Shapes Omega's rules do not know: a SonarQube token, a Slack webhook address, an npm token. */
const OWN_SHAPES = new RegExp(["sq[pu]_[0-9a-f]{40}", "https://hooks.slack.com/services/[A-Za-z0-9/_-]+", "npm_[A-Za-z0-9]{36}"].join("|"), "g");
/** The gh arguments whose next value is text a person reads. */
const TEXT_FLAGS = ["--body", "--title", "--comment"];
/** A bigger run file is not read by the check. */
const MAX_BYTES = 3000000;

/** The secret values in these settings and in the text of a .env file, longest first. */
export function secretValues(env: Record<string, string | undefined>, envFileText = ""): string[] {
	const found = new Set<string>();
	const add = (name: string, value: string | undefined) => {
		if (!value || !SECRET_NAME.test(name.trim().toUpperCase())) return;
		// A mail password is often written in groups with spaces and used without them
		for (const form of [value, value.replaceAll(" ", "")]) if (form.length >= MIN_LENGTH) found.add(form);
	};
	for (const [name, value] of Object.entries(env)) add(name, value);
	for (const raw of envFileText.split(LINE_BREAK)) {
		const line = raw.trim();
		const eq = line.indexOf("=");
		if (line.startsWith("#") || eq < 1) continue;
		let value = line.slice(eq + 1).trim();
		if (value.length >= 2 && (value.startsWith("'") || value.startsWith('"')) && value.endsWith(value[0])) value = value.slice(1, -1);
		add(line.slice(0, eq), value);
	}
	return [...found].sort((a, b) => b.length - a.length || a.localeCompare(b));
}

let envFileText: string | undefined;

/** This night's own secret values: from the environment, and from the .env file of the folder NightTrace runs in. */
export function ownValues(): string[] {
	if (envFileText === undefined) {
		const file = join(process.cwd(), ".env");
		envFileText = existsSync(file) ? readFileSync(file, "utf8") : "";
	}
	return secretValues(process.env, envFileText);
}

/** The text with every secret replaced by "[redacted]". Text without a secret comes back unchanged. */
export function redact(text: string, values: string[] = ownValues()): string {
	return redactSecretsInText(text, { values }).replace(OWN_SHAPES, REDACTED);
}

/** The same value with every text in it redacted: for the Morning Brief before it is saved and sent. */
export function redactDeep<T>(value: T, values: string[] = ownValues()): T {
	if (typeof value === "string") return redact(value, values) as T;
	if (Array.isArray(value)) return value.map((item) => redactDeep(item, values)) as T;
	if (typeof value === "object" && value !== null) {
		return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redactDeep(item, values)])) as T;
	}
	return value;
}

/** The arguments of a gh call with its title, body or comment redacted. The other arguments are left as they are. */
export function redactArgs(args: string[], values: string[] = ownValues()): string[] {
	return args.map((arg, index) => (index > 0 && TEXT_FLAGS.includes(args[index - 1]) ? redact(arg, values) : arg));
}

/** Every file under a folder, as paths from that folder, sorted by name. */
export function filesUnder(dir: string, prefix = ""): string[] {
	if (!existsSync(dir)) return [];
	return readdirSync(dir)
		.sort((a, b) => a.localeCompare(b))
		.flatMap((entry) => (statSync(join(dir, entry)).isDirectory() ? filesUnder(join(dir, entry), `${prefix}${entry}/`) : [`${prefix}${entry}`]));
}

/** The check "No secrets in the run files" of npm run verify: redaction would change none of the night's files. */
export function checkNoSecrets(night: string, nightDir: string, values: string[] = ownValues()): Check {
	const name = "No secrets in the run files";
	const bad: string[] = [];
	let read = 0;
	for (const file of filesUnder(nightDir)) {
		const path = join(nightDir, file);
		if (statSync(path).size > MAX_BYTES) continue;
		const text = readFileSync(path, "utf8");
		read += 1;
		if (redact(text, values) !== text) bad.push(file);
	}
	const detail = bad.length === 0
		? `${read} run file(s) read: Omega's secret redaction would change none of them`
		: `${read} run file(s) read: something that looks like a secret is in ${bad.slice(0, 5).join(", ")}${bad.length > 5 ? ` and ${bad.length - 5} more` : ""}`;
	return { night, name, result: bad.length === 0 ? "PASS" : "FAIL", detail };
}
