/**
 * npm run lessons: what a person does with lessons.
 *
 *   npm run lessons                                          list the accepted lessons and the open proposals
 *   npm run lessons -- mark <repo> <pr> bad "<reason>"       a person says a merge was wrong (the audit must exist)
 *   npm run lessons -- propose <repo> <pr> --target <path>   ask Tirion for a lesson about that merge, and prove it
 *   npm run lessons -- accept <proposal>                     run the proof again, then copy the lesson to lessons/
 *   npm run lessons -- drill                                 every lesson stops its traps and allows its controls
 *
 * Add --night <name> for a night other than "audit". Nothing here commits, pushes or merges: accepting a lesson
 * writes one file, and a person commits it. A merge a person marked is always shown as found by a person.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { mergedDiff } from "./agents/auditor.js";
import { reviewTirionArgs, runReviewTirion } from "./agents/reviewer.js";
import { lessonDrill, proposeLesson, proveInput, proveSafely, PROPOSAL_DIR, type ProofInput } from "./lesson-proposal.js";
import { lessonProblem, loadLessons, type Lesson, type Proof } from "./lessons.js";
import { findAudit, readAudits, saveAudit, type MergeAudit } from "./merge-checks.js";
import { runCommand } from "./run.js";
import { findGit, findTirion } from "./tools.js";

const NL = String.fromCharCode(10);
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** A folder inside the runs folder, from a name a person typed; undefined when the name is not a plain name. */
export function nightFolder(runsDir: string, night: string): string | undefined {
	const base = resolve(runsDir);
	const dir = resolve(base, basename(night));
	return NAME.test(night) && dir.startsWith(base + sep) ? dir : undefined;
}

/** The lines of "npm run lessons": accepted lessons, then open proposals of every night. */
export function listLines(lessons: Lesson[], runsDir: string): string[] {
	const lines = lessons.length === 0 ? ["No lesson is accepted yet."] : lessons.map((lesson) => `${lesson.id}  ${lesson.title}  (from ${lesson.learnedFrom ? `${lesson.learnedFrom.repo} #${lesson.learnedFrom.pr}` : "a person"})`);
	const nights = existsSync(runsDir) ? readdirSync(runsDir).filter((name) => existsSync(`${runsDir}/${name}/${PROPOSAL_DIR}`)) : [];
	for (const night of nights.sort((a, b) => a.localeCompare(b))) {
		for (const file of readdirSync(`${runsDir}/${night}/${PROPOSAL_DIR}`).filter((name) => name.endsWith(".json") && !name.endsWith(".proof.json")).sort((a, b) => a.localeCompare(b))) {
			lines.push(`proposal  ${night}/${file.slice(0, -5)}  waits for a person: npm run lessons -- accept ${file.slice(0, -5)} --night ${night}`);
		}
	}
	return lines;
}

/** A person says a merge was wrong. The verdict of the code stays as it is; the record says who found it. */
export function markBad(nightDir: string, repo: string, pr: number, reason: string): string {
	const audit = findAudit(nightDir, repo, pr);
	if (!audit) return `no audit of ${repo} #${pr} here: run npm run audit first`;
	if (reason.trim() === "") return "a reason is needed";
	saveAudit(nightDir, { ...audit, markedBy: "person", personReason: reason.trim().slice(0, 500) });
	return `${repo} #${pr} is marked as wrong, found by a person: ${reason.trim().slice(0, 500)}`;
}

/** Who found that a merge was wrong: a mark by a person is never counted as the Auditor's. */
export function foundBy(audit: MergeAudit): string {
	return audit.markedBy === "person" ? "found by a person" : "found by the Auditor";
}

/** Accept a proposal: the proof runs again with today's lessons, and only then is the lesson written to lessons/. */
export function acceptProposal(nightDir: string, name: string, lessonsDir: string, now: Date = new Date(), prove: (input: ProofInput) => Proof = proveSafely): string {
	const file = `${nightDir}/${PROPOSAL_DIR}/${basename(name)}.json`;
	if (!NAME.test(name) || !existsSync(file)) return `no proposal named ${name} here`;
	let lesson: Lesson, saved: { input?: ProofInput };
	try {
		lesson = JSON.parse(readFileSync(file, "utf8"));
		saved = JSON.parse(readFileSync(file.replace(/[.]json$/, ".proof.json"), "utf8"));
	} catch {
		return `the proposal ${name} or its proof cannot be read`;
	}
	const problem = lessonProblem(lesson);
	if (problem || !saved.input) return `the proposal ${name} cannot be used: ${problem ?? "its proof has no input"}`;
	const lessons = loadLessons(lessonsDir);
	if (lessons.some((other) => other.id === lesson.id)) return `a lesson ${lesson.id} is accepted already`;
	const proof = prove({ ...saved.input, lesson, lessons });
	if (!proof.pass) return `not accepted: the proof fails today (${proof.lines.filter((line) => !line.pass).map((line) => `${line.name}: ${line.detail}`).join("; ")})`;
	mkdirSync(lessonsDir, { recursive: true });
	writeFileSync(`${lessonsDir}/${lesson.id}.json`, `${JSON.stringify({ ...lesson, acceptedBy: "person", acceptedAt: now.toISOString() }, null, 2)}${NL}`);
	return `accepted ${lesson.id} "${lesson.title}": ${proof.summary}. It is in ${lessonsDir}/${lesson.id}.json; commit it to make it a guard for every night.`;
}

/** Asks Tirion for a lesson, as the Auditor, with read-only tools. The prompts and the answers are kept in the work folder. */
export function tirionAsks(tirion: string, work: string, pr: number): (prompt: string, round: number) => Promise<string> {
	return async (prompt, round) => {
		mkdirSync(work, { recursive: true });
		const promptFile = `${work}/pr-${pr}.prompt.${round}.txt`;
		writeFileSync(promptFile, prompt);
		return (await runReviewTirion(tirion, work, pr, round, ["--prompt", `@${promptFile}`, "--timeout", "600", ...reviewTirionArgs(work)], `${work}/pr-${pr}.result.${round}.json`, "Auditor")).finalText;
	};
}

function option(name: string): string | undefined {
	return process.argv.find((value, i, all) => all[i - 1] === name);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const [command, ...rest] = process.argv.slice(2);
	if (command === "prove") {
		// The second process of a proof: the input comes on stdin and the result goes to stdout
		console.log(JSON.stringify(proveInput(JSON.parse(readFileSync(0, "utf8")))));
		process.exit(0);
	}
	const runsDir = resolve(process.env.NIGHTTRACE_RUNS_DIR || "runs");
	const night = option("--night") ?? "audit";
	const nightDir = nightFolder(runsDir, night);
	if (!nightDir) {
		console.error("the night's name is not a folder name");
		process.exit(2);
	}
	if (command === undefined) {
		for (const line of listLines(loadLessons(), runsDir)) console.log(line);
	} else if (command === "drill") {
		const drill = lessonDrill(loadLessons());
		for (const line of [...drill.problems, drill.summary]) console.log(line);
		process.exit(drill.ok ? 0 : 1);
	} else if (command === "mark" && rest[2] === "bad") {
		console.log(markBad(nightDir, rest[0], Number(rest[1]), rest[3] ?? ""));
	} else if (command === "accept" && rest[0]) {
		console.log(acceptProposal(nightDir, rest[0], "lessons"));
	} else if (command === "propose" && rest[1]) {
		const target = option("--target") ?? process.env.TARGET ?? "";
		const git = findGit();
		const tirion = findTirion();
		const audit = findAudit(nightDir, rest[0], Number(rest[1]));
		if (!target || !git || !tirion || !audit) {
			console.error(audit ? "--target, git and Tirion are needed" : `no audit of ${rest[0]} #${rest[1]} in ${night}: run npm run audit first`);
			process.exit(2);
		}
		const diffOf = (sha: string) => mergedDiff({ target, run: runCommand, git }, sha);
		const others = readAudits(nightDir).filter((other) => other.repo === audit.repo && other.pr !== audit.pr);
		const diffs = async (list: MergeAudit[]) => (await Promise.all(list.map((other) => diffOf(other.mergeSha)))).filter((diff): diff is string => typeof diff === "string" && diff !== "");
		const result = await proposeLesson(audit, (await diffOf(audit.mergeSha)) ?? "", {
			nightDir, night, lessons: loadLessons(), ask: tirionAsks(tirion, `${nightDir}/${PROPOSAL_DIR}/work`, audit.pr),
			sound: await diffs(others.filter((other) => other.verdict === "SOUND" && other.markedBy !== "person")),
			bad: await diffs(others.filter((other) => other.needsRevert || other.markedBy === "person")),
		});
		console.log(`${rest[0]} #${rest[1]} (${foundBy(audit)}): ${result.status}, ${result.detail}`);
	} else {
		console.error('Usage: npm run lessons [-- mark <repo> <pr> bad "<reason>" | propose <repo> <pr> --target <path> | accept <proposal> | drill] [--night <name>]');
		process.exit(2);
	}
	process.exit(0);
}
