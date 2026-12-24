// Sample Assimilations shaped exactly as the CLI contract gives them (assimilationmodel.js), for the tests and for
// a look at the view before `fleetctl assimilation` exists on a machine (task P8.SS1.SH1.T65). Shown only while
// fixture mode is on (palette "Assimilations: sample data on", or demo mode); the view then says so in a banner.
// Nothing here is written anywhere.

const at = (minAgo) => new Date(Date.UTC(2026, 10, 28, 12, 0) - minAgo * 60000).toISOString();

const notesSpecies = [
  { name: "notes-mac", path: "/Applications/Notes.app", sector: "macstudios-mac-studio", scan: { task: "P3.SS1.SH1.T1", state: "done" } },
  { name: "onenote-pc", path: "C:\\Program Files\\Microsoft Office\\root\\Office16\\ONENOTE.EXE", sector: "windows", scan: { task: "P3.SS1.SH1.T2", state: "paused" } },
  { name: "obsidian-pc", path: "C:\\Users\\owner\\AppData\\Local\\Programs\\Obsidian\\Obsidian.exe", sector: "windows", scan: { task: "P3.SS1.SH1.T3", state: "done" } },
];

export const FIXTURE_LIST = [
  { id: "draft-autosave-like-notes", title: "Draft autosave like Notes", project: "wipEout", stage: "grilling", species: notesSpecies, updated: at(4) },
  { id: "tab-restore-after-a-crash", title: "Tab restore after a crash", project: "FleetCommand", stage: "scanning",
    species: [
      { name: "firefox-mac", path: "/Applications/Firefox.app", sector: "macstudios-mac-studio", scan: { task: "P5.SS1.SH1.T1", state: "running" } },
      { name: "edge-pc", path: "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe", sector: "windows", scan: { task: "P5.SS1.SH1.T2", state: "waiting" } },
    ], updated: at(22) },
  { id: "offline-sync-queue", title: "Offline sync queue", project: "StartupGenerator", stage: "awaiting-build",
    species: [{ name: "things-mac", path: "/Applications/Things3.app", sector: "macstudios-mac-studio", scan: { task: "P2.SS1.SH1.T1", state: "done" } }], updated: at(180) },
  { id: "how-spotlight-ranks-files", title: "How Spotlight ranks files", project: "firstmate", stage: "done",
    species: [{ name: "spotlight-mac", path: "/System/Library/CoreServices/Spotlight.app", sector: "macstudios-mac-studio", scan: { task: "P1.SS1.SH1.T1", state: "done" } }], updated: at(2900) },
];

const base = (id) => FIXTURE_LIST.find((a) => a.id === id);

export const FIXTURE_SHOW = {
  "draft-autosave-like-notes": {
    ...base("draft-autosave-like-notes"),
    understand: "How each program saves a draft while the owner types, and how it recovers one after a crash.",
    outcome: "wipEout saves every draft as you type and brings it back after a crash, with no Save button.",
    findings: {
      "notes-mac": "docs/assimilations/draft-autosave-like-notes/findings-notes-mac.md",
      "obsidian-pc": "docs/assimilations/draft-autosave-like-notes/findings-obsidian-pc.md",
    },
    grilling: {
      rounds: [
        { n: 1, hold: "H-P3-R1", state: "answered", questions: [
          { q: "Save on every keystroke, or after a pause in typing?", options: ["After a 2 s pause", "Every keystroke", "Every 30 s"], recommended: "After a 2 s pause", answer: "After a 2 s pause" },
        ] },
        { n: 2, hold: "H-P3-R2", state: "open", questions: [
          { q: "Where do unsaved drafts live: next to the document, or in one app folder?", options: ["One app folder, like Notes", "Next to the document", "Both"], recommended: "One app folder, like Notes", answer: null },
          { q: "After a crash, restore drafts silently or ask first?", options: ["Ask first, with a preview", "Restore silently", "Restore and show a toast"], recommended: "Ask first, with a preview", answer: null },
          { q: "How many old drafts to keep per document?", options: ["The last 10", "Only the newest", "All for 30 days"], recommended: "The last 10", answer: null },
        ] },
      ],
    },
    spec: null,
    tickets: [],
    paused: [{ species: "onenote-pc", reason: "The model declined to inspect ONENOTE.EXE and stopped.", choices: ["continue", "retry", "drop"] }],
  },
  "tab-restore-after-a-crash": {
    ...base("tab-restore-after-a-crash"),
    understand: "How each browser keeps its open tabs so it can bring them back after a crash.",
    outcome: "",
    findings: {},
    grilling: { rounds: [] },
    spec: null,
    tickets: [],
    paused: [],
  },
  "offline-sync-queue": {
    ...base("offline-sync-queue"),
    understand: "How Things queues edits made offline and replays them when the network comes back.",
    outcome: "StartupGenerator keeps working offline and syncs once online, with no lost edits.",
    findings: { "things-mac": "docs/assimilations/offline-sync-queue/findings-things-mac.md" },
    grilling: { rounds: [{ n: 1, hold: "H-P2-R1", state: "answered", questions: [
      { q: "Replay edits in order, or merge them by field?", options: ["In order", "Merge by field"], recommended: "In order", answer: "In order" },
    ] }] },
    spec: "docs/assimilations/offline-sync-queue/spec.md",
    tickets: [
      { task: "P2.SS3.SH1.T1", title: "Queue edits while offline", after: [], state: "backlog" },
      { task: "P2.SS3.SH1.T2", title: "Replay the queue when the network returns", after: ["P2.SS3.SH1.T1"], state: "backlog" },
      { task: "P2.SS3.SH1.T3", title: "Show an offline badge with the queue length", after: ["P2.SS3.SH1.T1"], state: "backlog" },
    ],
    paused: [],
  },
  "how-spotlight-ranks-files": {
    ...base("how-spotlight-ranks-files"),
    understand: "How Spotlight ranks files for a short query.",
    outcome: "",
    findings: { "spotlight-mac": "docs/assimilations/how-spotlight-ranks-files/findings-spotlight-mac.md" },
    grilling: { rounds: [] },
    spec: null,
    tickets: [],
    paused: [],
  },
};

// Sample text of a findings report or spec (the real one is read from the project's checkout).
export const FIXTURE_TEXT = `# Findings: notes-mac

## What it does
Notes writes the open note to its store 2 s after typing stops, and on every switch away from the note.

## How
- A debounce timer on the text view's change notification starts the save.
- Drafts go to one app-wide store, never next to an exported document.
- After a crash the store already holds the last save; nothing is replayed.

## Evidence
- NotesShared.framework: -[ICNoteEditorViewController textViewDidChange:] schedules -saveNoteAfterDelay:.
`;

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./assimilationfixture.js";
import { registerMod } from "./modreg.js";
registerMod("assimilationfixture", SELF_MOD);
