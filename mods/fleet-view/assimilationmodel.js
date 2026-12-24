// The Assimilations view's pure logic (task P8.SS1.SH1.T65). No gpui import, so it loads in tests on every platform.
// An Assimilation is the whole flow of analysis, grilling, spec and tickets for one Desired outcome, held as a Planet
// in the project's plan. A Species is one program at one path on one Sector; its Scan is the REA task that
// studies it and writes a findings report. The data comes from the CLI contract shared with the other two tasks:
//   fleetctl assimilation list --json        -> [{ id, title, project, stage, species: [{ name, path, sector, scan: { task, state } }], updated }]
//   fleetctl assimilation show <id> --json   -> a list item plus { understand, outcome, findings: { <species>: path },
//                                               grilling: { rounds: [{ n, hold, questions: [{ q, options, recommended, answer }], state }] },
//                                               spec: path | null, tickets: [{ task, title, after, state }], paused: [{ species, reason, choices }] }
//   fleetctl assimilation new --species <path>@<sector> ... --understand <text> [--outcome <text>] (--project <name> | --new-project <name>) [--json]
//   fleetctl assimilation scan-choice <id> <species> continue|retry|drop
//   fleetctl assimilation build <id>   |   fleetctl assimilation stop <id>
// No confirmation step and no refusal check on the owner's words (docs/adr/0001-no-rails-on-rea-tasks.md).

const arr = (x) => (Array.isArray(x) ? x : []);
const str = (x) => (x == null ? "" : String(x));

// ------------------------------------------------------------ stages
export const STAGES = [
  ["scanning", "Scanning"],
  ["grilling", "Grilling"],
  ["spec", "Spec"],
  ["tickets", "Tickets"],
  ["awaiting-build", "Awaiting build"],
  ["building", "Building"],
  ["done", "Done"],
];
// "Awaiting build", "awaiting_build" and "awaiting-build" are one stage; anything unknown is kept as it was said.
export function stageKey(stage) {
  const k = str(stage).trim().toLowerCase().replace(/[\s_]+/g, "-");
  return STAGES.some(([s]) => s === k) ? k : k || "scanning";
}
// "Stopped" is not a step of the flow: the owner stopped it (fleetctl assimilation stop).
export function stageLabel(stage) {
  const k = stageKey(stage);
  if (k === "stopped") return "Stopped";
  return STAGES.find(([s]) => s === k)?.[1] ?? str(stage);
}
export const stageIndex = (stage) => STAGES.findIndex(([s]) => s === stageKey(stage));
// Which colour a stage is drawn in: "info" running, "warn" waits on the owner, "ok" done.
export function stageTone(stage) {
  const k = stageKey(stage);
  if (k === "done") return "ok";
  if (k === "stopped") return "dim";
  if (k === "grilling" || k === "awaiting-build") return "warn";
  return "info";
}

// ------------------------------------------------------------ scans
const SCAN_LABEL = { waiting: "Waiting", queued: "Waiting", backlog: "Waiting", ready: "Waiting", running: "Scanning", doing: "Scanning",
  working: "Scanning", review: "Report in", done: "Report in", "report in": "Report in", paused: "Paused", failed: "Failed",
  declined: "Declined", blocked: "Paused", dropped: "Dropped", continued: "Skipped", skipped: "Skipped" };
export const scanLabel = (state) => SCAN_LABEL[str(state).toLowerCase()] ?? (str(state) || "Waiting");
export function scanTone(state) {
  const s = str(state).toLowerCase();
  if (["done", "review", "report in"].includes(s)) return "ok";
  if (["paused", "failed", "declined", "blocked"].includes(s)) return "bad";
  if (["dropped", "continued", "skipped"].includes(s)) return "dim";
  if (["running", "doing", "working"].includes(s)) return "info";
  return "dim";
}

// The three ways out of a failed or declined Scan; only that Scan pauses, the rest of the Assimilation goes on.
export const PAUSE_CHOICES = [
  ["continue", "Continue without it"],
  ["retry", "Retry on another model"],
  ["drop", "Drop the Species"],
];
// A paused entry's choices as [key, label]: keys or labels on record are both understood; none on record = all three.
export function pauseChoices(entry) {
  const got = arr(entry?.choices).map((c) => str(typeof c === "object" && c ? c.key ?? c.choice ?? c.text : c).trim().toLowerCase());
  if (!got.length) return PAUSE_CHOICES;
  const out = PAUSE_CHOICES.filter(([k, l]) => got.some((g) => g === k || g === l.toLowerCase() || g.startsWith(k)));
  return out.length ? out : PAUSE_CHOICES;
}

// ------------------------------------------------------------ the list
// One key per Assimilation across both machines: its fleet, its project and its id.
export const assimKey = (a) => `${a?.fleet && a.fleet !== "local" ? a.fleet : "local"}:${str(a?.project)}:${str(a?.id)}`;
export function parseKey(key) {
  const s = str(key);
  const i = s.indexOf(":");
  const j = s.indexOf(":", i + 1);
  if (i < 0 || j < 0) return { fleet: "local", project: "", id: s };
  return { fleet: s.slice(0, i), project: s.slice(i + 1, j), id: s.slice(j + 1) };
}
// The list `assimilation list --json` gave on each machine, as one list: every item stamped with the fleet it came
// from (a machine calls itself "local"), one entry per project and id (a project checked out on both machines
// holds one plan), newest first.
export function mergeLists(byFleet) {
  const seen = new Map();
  for (const { fleet, items } of arr(byFleet)) {
    for (const raw of arr(Array.isArray(items) ? items : items?.assimilations)) {
      if (!raw || raw.id == null) continue;
      const a = { ...raw, fleet: raw.fleet && raw.fleet !== "local" ? raw.fleet : fleet || "local", species: arr(raw.species) };
      const k = `${str(a.project)}:${str(a.id)}`;
      // Task P10.SS1.SH1.T93: of two machines' copies the newest wins (then the first fleet given), not the copy of
      // the machine that draws, so every machine names the same one.
      const prev = seen.get(k);
      if (!prev || str(a.updated) > str(prev.updated)) seen.set(k, a);
    }
  }
  return [...seen.values()].sort((x, y) => str(y.updated).localeCompare(str(x.updated)));
}
// One line under the title in the list: "2 Species · 1 report in · 1 paused".
export function listSummary(a) {
  const sp = arr(a?.species);
  const n = (f) => sp.filter((s) => f(str(s?.scan?.state).toLowerCase())).length;
  const done = n((s) => ["done", "review", "report in"].includes(s));
  const paused = n((s) => ["paused", "failed", "declined", "blocked"].includes(s));
  return [`${sp.length} Species`, done ? `${done} report${done === 1 ? "" : "s"} in` : "", paused ? `${paused} paused` : ""].filter(Boolean).join(" · ");
}

// ------------------------------------------------------------ the page
// The page's tabs: one per Species (its scan state as the count), then Grilling, Spec and Tickets.
export function pageTabs(show) {
  const tabs = arr(show?.species).map((s) => [`species:${s.name}`, s.name, scanLabel(s?.scan?.state)]);
  const open = openRounds(show).length;
  tabs.push(["grilling", "Grilling", open ? `${open} waiting` : arr(show?.grilling?.rounds).length || ""]);
  tabs.push(["spec", "Spec", show?.spec ? "" : "—"]);
  tabs.push(["tickets", "Tickets", arr(show?.tickets).length || ""]);
  return tabs;
}
// The tab to show: the one asked for when it exists, else an open grilling round, else the first Species.
export function pickTab(show, asked) {
  const tabs = pageTabs(show);
  if (asked && tabs.some(([k]) => k === asked)) return asked;
  if (openRounds(show).length) return "grilling";
  return tabs[0]?.[0] ?? "grilling";
}
// A Species tab's content: the Species, its findings report's path and, when its Scan paused, why and the choices.
export function speciesDetail(show, name) {
  const s = arr(show?.species).find((x) => x.name === name) ?? null;
  if (!s) return null;
  const findings = show?.findings && typeof show.findings === "object" ? show.findings[name] ?? null : null;
  const paused = arr(show?.paused).find((p) => p.species === name) ?? null;
  return { ...s, findings, paused, choices: paused ? pauseChoices(paused) : [] };
}

// ------------------------------------------------------------ grilling
const roundOpen = (r) => !["answered", "done", "closed"].includes(str(r?.state).toLowerCase());
export const openRounds = (show) => arr(show?.grilling?.rounds).filter(roundOpen);
export const isRoundOpen = roundOpen;
// The options of a question as text, the recommended one first and marked.
export function questionOptions(q) {
  const opts = arr(q?.options).map((o) => str(typeof o === "object" && o ? o.text ?? o.label : o)).filter(Boolean);
  const rec = str(q?.recommended);
  if (rec && !opts.includes(rec)) opts.unshift(rec);
  return rec ? [rec, ...opts.filter((o) => o !== rec)] : opts;
}
// What the owner said for one question: the picked option, or the typed words (which win when there are some).
export function questionAnswer(q, pick) {
  const words = str(pick?.words).trim();
  if (words) return words;
  const opts = questionOptions(q);
  if (pick?.option != null && opts.includes(pick.option)) return pick.option;
  return str(q?.recommended) || opts[0] || "";
}
// Accept all: every question takes its recommended answer.
export const acceptAll = (round) => arr(round?.questions).map((q) => ({ option: str(q?.recommended) || questionOptions(q)[0] || "" }));
// The answer of a round as one held-decision answer: one numbered line per question.
export function roundWords(round, picks) {
  return arr(round?.questions).map((q, i) => `${i + 1}. ${str(q?.q)}\n   ${questionAnswer(q, arr(picks)[i])}`).join("\n");
}
// `fleetctl answer <hold> --words <answers> [--root <project>]`: the round is the same held decision the
// Decisions page shows, so answering it in either place answers both. null when a question has no answer.
export function roundAnswerArgs(round, picks, root, by = "fleet-admiral") {
  if (!round?.hold) return null;
  const qs = arr(round.questions);
  if (!qs.length || qs.some((q, i) => !questionAnswer(q, arr(picks)[i]))) return null;
  const args = ["answer", str(round.hold), "--by", by];
  if (root) args.push("--root", str(root));
  args.push("--words", roundWords(round, picks));
  return args;
}
// Every open round of every Assimilation, with its Assimilation (the Decisions page lists these).
export function openRoundsOf(details) {
  const out = [];
  for (const a of arr(details)) for (const r of openRounds(a)) out.push({ a, round: r });
  return out;
}

// ------------------------------------------------------------ commands
// The New Assimilation form's values as `assimilation new` arguments, or { error } naming what is missing.
// species: [{ path, sector }] (blank rows are left out); project: a name, or "" with newProject set.
export function newAssimilationArgs(v) {
  const species = arr(v?.species).map((s) => ({ path: str(s?.path).trim(), sector: str(s?.sector).trim() })).filter((s) => s.path);
  if (!species.length) return { error: "Add at least one Species: the program's path and its Sector." };
  const noSector = species.find((s) => !s.sector);
  if (noSector) return { error: `Pick the Sector that holds ${noSector.path}.` };
  const understand = str(v?.understand).trim();
  if (!understand) return { error: "Say what to understand." };
  const isNew = v?.project === NEW_PROJECT;
  const project = isNew ? str(v?.newProject).trim() : str(v?.project).trim();
  if (!project) return { error: isNew ? "Name the new project." : "Pick a project, or make a new one." };
  const args = ["assimilation", "new"];
  for (const s of species) args.push("--species", `${s.path}@${s.sector}`);
  args.push("--understand", understand);
  const outcome = str(v?.outcome).trim();
  if (outcome) args.push("--outcome", outcome);
  args.push(isNew ? "--new-project" : "--project", project);
  args.push("--json");
  return { args };
}
export const NEW_PROJECT = "__new";
export const scanChoiceArgs = (a, species, choice) => ["assimilation", "scan-choice", str(a?.id), str(species), str(choice)];
export const buildArgs = (a) => ["assimilation", "build", str(a?.id)];
export const stopArgs = (a) => ["assimilation", "stop", str(a?.id)];
// The Build button: live once the tickets are in and the build Ship waits for the owner's word.
export const canBuild = (a) => stageKey(a?.stage) === "awaiting-build";
export const canStop = (a) => !["done", "stopped"].includes(stageKey(a?.stage));
// Tickets are build-Ship Tasks: edited and dropped as tasks of the Assimilation's project.
export const ticketSetArgs = (tk, title) => ["task", "set", str(tk?.task), "--title", str(title)];
export const ticketDropArgs = (tk) => ["task", "rm", str(tk?.task)];
export const afterText = (after) => (Array.isArray(after) ? after : after ? [after] : []).map(str).filter(Boolean).join(", ");

// The Sector choices of a Species row: the fleet's machines by name (the Mac and the PC).
export function sectorChoices(machines) {
  const names = arr(machines).map((m) => str(typeof m === "object" && m ? m.sector ?? m.name : m)).filter(Boolean);
  return [...new Set(names)];
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./assimilationmodel.js";
import { registerMod } from "./modreg.js";
registerMod("assimilationmodel", SELF_MOD);
