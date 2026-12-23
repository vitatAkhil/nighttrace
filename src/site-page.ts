/**
 * A night's page on the site: one screen that shows what the crew did, and lets the reader pick any job and see its
 * path, its numbers and its log lines.
 *
 * The page is one file with no server behind it. The night's facts (src/site-data.ts) are put into the page as a
 * JSON block, and a small script (src/site-assets.ts) shows them. Every text that came from a run file is escaped
 * here or is set as text by the script, so nothing from outside can become markup.
 */
import { esc, hero } from "./hero.js";
import { CLIENT, STYLE } from "./site-assets.js";
import { STAGES, type NightData } from "./site-data.js";

const NL = String.fromCharCode(10);
const PROJECT = "https://github.com/vitatAkhil/nighttrace";
const FONTS = "https://fonts.googleapis.com/css2?family=Archivo:wght@700&family=Open+Sans:wght@400;600;700&display=swap";
const ICON = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' fill='%23131313'/%3E%3Ccircle cx='16' cy='16' r='8' fill='%2300a897'/%3E%3C/svg%3E";

/** The night's facts as a JSON block that a page can hold: no "<" is left in it, so it cannot end the block or start a tag. */
export function dataBlock(data: NightData): string {
	const facts = { stages: STAGES, cards: data.cards, people: data.people, hours: data.hours, rows: data.rows, proof: data.proof, map: data.map };
	return JSON.stringify(facts).replaceAll("<", `${String.fromCharCode(92)}u003c`);
}

function head(title: string, about: string): string {
	return [
		`<!DOCTYPE html>`,
		`<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">`,
		`<title>${esc(title)}</title><meta name="description" content="${esc(about)}"><meta property="og:title" content="NightTrace, the night shift report"><meta property="og:description" content="${esc(about)}">`,
		`<link rel="icon" href="${ICON}">`,
		`<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link rel="stylesheet" href="${FONTS}">`,
		`<style>${STYLE.join(NL)}</style></head><body>`,
	].join(NL);
}

/** The nights, the newest first (their names sort by time). */
const newestFirst = (nights: NightData[]) => [...nights].sort((a, b) => b.id.localeCompare(a.id));

function kpi(value: string | number, label: string, tone = "acc"): string {
	return `<div class="${tone}"><b>${esc(value)}</b>${esc(label)}</div>`;
}

/** The table of all nights, the newest first, with the sum of them. */
export function shifts(nights: NightData[], current: string): string {
	const cell = (n: number, tone: string) => `<td class="${tone}">${n}</td>`;
	const rows = newestFirst(nights).map((night) => {
		const t = night.totals;
		return `<tr${night.id === current ? ' class="now"' : ""}><td><a href="${esc(night.id)}.html">${esc(night.label)}</a></td><td>${t.jobs}</td>${cell(t.merged, "merged")}${cell(t.person, "wait")}${cell(t.quit, "quit")}</tr>`;
	});
	const sum = (pick: (night: NightData) => number) => nights.reduce((total, night) => total + pick(night), 0);
	const foot = `<tfoot><tr><td>All ${nights.length} nights</td><td>${sum((n) => n.totals.jobs)}</td>${cell(sum((n) => n.totals.merged), "merged")}${cell(sum((n) => n.totals.person), "wait")}${cell(sum((n) => n.totals.quit), "quit")}</tr></tfoot>`;
	return `<table><tr><th>Shift</th><th>Jobs</th><th>Merged</th><th>Person</th><th>Given up</th></tr>${rows.join("")}${nights.length > 1 ? foot : ""}</table>`;
}

/** The page of one night. "nights" are all published nights, for the list at the top and the table. */
export function page(data: NightData, nights: NightData[] = [data]): string {
	const t = data.totals;
	const about = `What the NightTrace crew did on the ${data.project || "target"} project: ${t.merged} merged, ${t.person} need a person, ${t.quit} given up.`;
	const options = newestFirst(nights).map((night) => `<option value="${esc(night.id)}"${night.id === data.id ? " selected" : ""}>${esc([night.label, [night.project, night.day].filter((word) => word !== "").join(", ")].filter((word) => word !== "").join(": "))}</option>`);
	const tabs = [["shifts", "Shifts"], ["proof", "Proof"], ["log", "Log"], ...(data.map.length > 0 ? [["map", "Repo map"]] : [])];
	const failed = t.checked - t.passed;
	const ended = (kind: string) => data.cards.filter((card) => card.kind === kind).length;
	return [
		head(`NightTrace, ${data.label}`, about),
		`<header><a class="brand" href="index.html">Night<i>Trace</i></a><select id="night" aria-label="Choose a shift" autocomplete="off">${options.join("")}</select><a class="gh" href="${PROJECT}">GitHub</a></header>`,
		`<main>`,
		hero({ merged: t.merged, waiting: ended("wait"), gaveUp: t.quit, noChange: ended("none") }, data.project, data.span === "" ? "" : `${data.span}.`, data.note),
		`<section id="kpi" aria-label="Shift totals">${[
			kpi(t.jobs, t.jobs === 1 ? "job" : "jobs"), kpi(t.merged, "merged", "merged"), kpi(t.person, t.person === 1 ? "needs a person" : "need a person", "wait"), kpi(t.quit, "given up", "quit"),
			kpi(t.runTime, "run time"), kpi(t.kills, t.kills === 1 ? "crash test" : "crash tests"), kpi(t.recovery, "back after a crash"), kpi(`${t.passed}/${t.checked}`, "proof checks", failed > 0 ? "quit" : "merged"),
		].join("")}</section>`,
		`<section class="panel" id="band" aria-label="Path of the selected job"><ol id="stages"></ol></section>`,
		`<section class="panel" id="list" aria-label="Jobs"><div class="tabs" role="tablist"><button type="button" role="tab" data-tab="merged">Merged</button><button type="button" role="tab" data-tab="person">Person</button><button type="button" role="tab" data-tab="quit">Given up</button></div><div class="scroll" id="cards"></div></section>`,
		`<section class="panel" id="info"><div class="top"><h2>Job</h2></div><div class="scroll" id="detail"></div></section>`,
		`<section class="panel" id="shift"><div class="top"><h2>Timeline</h2><span>${esc(data.span)}</span></div><div class="plot" id="plot"></div></section>`,
		`<section class="panel" id="log"><div class="top" role="tablist">${tabs.map(([id, name]) => `<button type="button" role="tab" data-log="${id}">${name}</button>`).join("")}</div><div class="scroll" id="shifts">${shifts(nights, data.id)}</div><div class="scroll" id="lines" hidden></div></section>`,
		`</main>`,
		`<footer>Tirion · SonarQube · Omega · <a href="${PROJECT}/tree/main/runs/${esc(data.id)}">Run files</a>${data.sealed ? " (sealed)" : ""} · Read from the saved run files, not live</footer>`,
		`<noscript><p class="empty">This report needs JavaScript. The same facts are in the saved run files on GitHub.</p></noscript>`,
		`<script type="application/json" id="data">${dataBlock(data)}</script>`,
		`<script>${CLIENT.join(NL)}</script></body></html>`,
	].join(NL);
}

/** The page when no night is published yet. */
export function emptyPage(): string {
	return [head("NightTrace", "The NightTrace night shift report."), `<header><a class="brand" href="index.html">Night<i>Trace</i></a><a class="gh" href="${PROJECT}">GitHub</a></header>`, `<p class="empty">No night is published yet.</p></body></html>`].join(NL);
}