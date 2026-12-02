// Rebuilds the generated parts of profile/README.md from projects.json and asks the AIs once a day whether they know each
// project (with the Seenstat CLI). Runs in the GitHub Action "Daily AI check"; locally: SEENSTAT_CLI=<path> node scripts/update-profile.mjs
// Without OPENROUTER_API_KEY it only rebuilds the project list. The key is never printed.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const README = "profile/README.md";
const CSV = "data/ai-visibility.csv";
const ENGINES = [["chatgpt", "ChatGPT"], ["claude", "Claude"], ["gemini", "Gemini"], ["perplexity", "Perplexity"]];
const projects = JSON.parse(readFileSync("projects.json", "utf8"));
const today = new Date().toISOString().slice(0, 10);
const esc = (s) => String(s).replace(/\|/g, "\\|").replace(/[<>]/g, "");

function replaceBetween(text, name, body) {
  const start = `<!-- ${name}:start -->`, end = `<!-- ${name}:end -->`;
  const i = text.indexOf(start), j = text.indexOf(end);
  if (i < 0 || j < i) throw new Error(`markers ${name} missing in ${README}`);
  return text.slice(0, i + start.length) + "\n" + body.trim() + "\n" + text.slice(j);
}

function check(p) {
  const cli = process.env.SEENSTAT_CLI;
  if (!cli || !process.env.OPENROUTER_API_KEY) return null;
  try {
    const out = execFileSync("node", [cli, "check", p.aiCheck.domain, "--question", p.aiCheck.question, "--json", "--budget", "0.3", "--yes"], {
      encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 8 * 60_000, env: process.env,
    });
    return JSON.parse(out);
  } catch (error) {
    const msg = String(error?.stderr || error?.message || error).split(process.env.OPENROUTER_API_KEY).join("[key]");
    console.error(`check ${p.name} failed: ${msg.slice(0, 300)}`);
    return null;
  }
}

/** Rows of the history file for one project and day: date,project,engine,hits,total */
function history(project) {
  if (!existsSync(CSV)) return [];
  return readFileSync(CSV, "utf8").trim().split("\n").slice(1).map((l) => l.split(",")).filter((r) => r[1] === project);
}

const rows = [];
for (const p of projects) {
  if (!p.aiCheck) continue;
  const result = check(p);
  if (result) {
    // One measurement per project and day: a second run on the same day replaces the first.
    const header = "date,project,engine,hits,total";
    const kept = existsSync(CSV) ? readFileSync(CSV, "utf8").trim().split("\n").slice(1).filter((l) => !l.startsWith(`${today},${p.name},`)) : [];
    const per = new Map(result.summary.perEngine.map((e) => [e.engine, e.mentioned]));
    const fresh = ENGINES.filter(([id]) => per.get(id)).map(([id]) => `${today},${p.name},${id},${per.get(id).hits},${per.get(id).total}`);
    writeFileSync(CSV, [header, ...kept, ...fresh].join("\n") + "\n");
    const instead = (result.summary.competitors || []).slice(0, 3).map((c) => c.key).join(", ");
    if (instead) writeFileSync(`data/instead-${p.name.toLowerCase()}.txt`, instead + "\n");
    console.log(`${p.name}: named in ${result.summary.overall.mentioned.hits} of ${result.summary.overall.mentioned.total} answers, cost ${result.costUsd} USD`);
  }
  const past = history(p.name);
  const lastDate = past.length ? past[past.length - 1][0] : null;
  const last = new Map(past.filter((r) => r[0] === lastDate).map((r) => [r[2], r]));
  const cell = (id) => { const r = last.get(id); return !r ? "·" : Number(r[3]) > 0 ? "**named**" : "not yet"; };
  const days = new Set(past.map((r) => r[0])).size;
  const insteadFile = `data/instead-${p.name.toLowerCase()}.txt`;
  const instead = existsSync(insteadFile) ? readFileSync(insteadFile, "utf8").trim() : "";
  rows.push(`| [${esc(p.name)}](https://github.com/${p.repo}) | ${esc(p.aiCheck.question)} | ${ENGINES.map(([id]) => cell(id)).join(" | ")} | ${esc(instead) || "·"} | ${days} |`);
}

const projectTable = [
  "| Project | What it does | Status |",
  "| --- | --- | --- |",
  ...projects.map((p) => `| **[${esc(p.name)}](https://github.com/${p.repo})** · [${esc(new URL(p.url).host)}](${p.url}) | ${esc(p.what)} | ${esc(p.status)} |`),
].join("\n");

const aiSection = [
  "Every morning a GitHub Action asks ChatGPT, Claude, Gemini and Perplexity the question a customer would ask, with [Seenstat](https://github.com/fabianobuilds/seenstat), and writes the answer here. Building in public means watching this go from «not yet» to «named».",
  "",
  "| Project | Question | ChatGPT | Claude | Gemini | Perplexity | Named instead | Days measured |",
  "| --- | --- | --- | --- | --- | --- | --- | --- |",
  ...rows,
  "",
  `<sub>Last update ${today}. Full history in [data/ai-visibility.csv](https://github.com/fabianobuilds/.github/blob/main/data/ai-visibility.csv).</sub>`,
].join("\n");

let text = readFileSync(README, "utf8");
text = replaceBetween(text, "projects", projectTable);
text = replaceBetween(text, "ai", aiSection);
writeFileSync(README, text);
console.log("README updated");
