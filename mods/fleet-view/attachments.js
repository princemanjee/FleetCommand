// Files attached to a team chat message (task P4.SS1.SH1.T21).
// The composer stages each file with `fleetctl chat attach <path>` (a pasted picture: `fleetctl chat paste`), which
// copies it under <fleet home>/chat-files/<id>/<name> on this machine. On send, a spacedock on another machine gets
// the file with `fleetctl --fleet <machine> chat attach <copy> --id <id>`, which writes it into that machine's fleet
// home and answers with the path there. The message carries one line per file:
//   [attached] <name> (<size>): <path on the spacedock's machine>
// so the First Mate (or any agent) reads the file at that path; the chat draws those lines as chips and thumbnails.
// Nothing here logs a file's contents: only its name, size and path.
import { appHome } from "herdr";
import { execFleetctl } from "./lib.js";

export const ATTACH_TAG = "[attached]";
export const CHAT_FILE_MAX = 10 * 1024 * 1024; // as src/chat-files.ts
export const MAX_FILES = 10; // one message
const IMAGE_RX = /\.(png|jpe?g|gif|webp|bmp|svg|tiff?|heic)$/i;
export const isImageName = (name) => IMAGE_RX.test(String(name ?? ""));
const ID_RX = /^[0-9]{8}-[0-9]{6}-[0-9a-f]{8}$/;

export function fmtSize(n) {
  n = Number(n) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

const baseName = (p) => String(p ?? "").split(/[\\/]/).filter(Boolean).pop() ?? "";
// The attachment id is the folder the file sits in (<fleet home>/chat-files/<id>/<name>).
export function idOfPath(path) {
  const parts = String(path ?? "").split(/[\\/]/).filter(Boolean);
  const id = parts[parts.length - 2] ?? "";
  return ID_RX.test(id) ? id : null;
}

export const attachLine = (f) => `${ATTACH_TAG} ${f.name} (${fmtSize(f.size)}): ${f.path}`;
// The words, then one "[attached] ..." per file, all on one line (`fleetctl say` takes a single line; the words keep
// its 500 characters and the files have room of their own, src/mailbox.ts checkText). Files alone make a message too.
export function withAttachments(text, files) {
  const words = String(text ?? "").replace(/\s+/g, " ").trim();
  return [words, ...(files ?? []).map(attachLine)].filter(Boolean).join(" ");
}

// A message's words and its files. A path runs to the next " [attached] " or the end, so it may hold spaces
// (C:\Users\someone\...). Kept per text (bounded), so a draw of 400 lines parses none it has seen.
const START_RX = /(^| )\[attached\] /;
const FILE_RX = /\[attached\] (.+?) \((\d+(?:\.\d+)? (?:B|KB|MB|GB))\): (.+?)(?= \[attached\] |$)/g;
const PARSED = new Map();
export function splitAttachments(text) {
  const s = String(text ?? "");
  if (!s.includes(ATTACH_TAG)) return { text: s, files: [] };
  const kept = PARSED.get(s);
  if (kept) return kept;
  const at = START_RX.exec(s);
  let out = { text: s, files: [] };
  if (at) {
    const files = [];
    for (const m of s.slice(at.index).matchAll(FILE_RX)) {
      const path = m[3].trim();
      files.push({ name: m[1], size: m[2], path, id: idOfPath(path), image: isImageName(m[1]) });
    }
    if (files.length) out = { text: s.slice(0, at.index).trim(), files };
  }
  if (PARSED.size > 2000) PARSED.clear();
  PARSED.set(s, out);
  return out;
}

// Herdr draws a picture only from its own folder (image() resolves against the app's home), so staging keeps a copy of
// each picture under <app home>/chat-thumbs/<id>/<name>, and the chat draws it by that relative path.
export const THUMBS = "chat-thumbs";
export const thumbRel = (f) => (f?.id && f?.image ? `${THUMBS}/${f.id}/${f.name}` : null);
const thumbArgs = () => { try { const h = appHome(); return h ? ["--thumbs", `${String(h).replace(/\\/g, "/")}/${THUMBS}`] : []; } catch { return []; } };

const firstLine = (s) => String(s ?? "").trim().split(/\r?\n/)[0].replace(/^fleetctl chat: /, "");
const parseFiles = (out) => {
  try {
    const v = JSON.parse(String(out ?? "").replace(/^﻿/, ""));
    return Array.isArray(v) ? v : [];
  } catch { return []; }
};

// Stages files from this machine (the picker or a drop). Each file is staged on its own, so one refused file (too big,
// a folder) does not keep the others out: { files, errors }.
export async function stageFiles(paths, run = execFleetctl) {
  const files = [];
  const errors = [];
  for (const p of paths ?? []) {
    let r;
    try { r = await run(["chat", "attach", String(p), ...thumbArgs(), "--json"], { timeout: 60000, urgent: true }); } catch (e) { r = { code: 1, stderr: String(e?.message ?? e) }; }
    if (r?.code === 0) files.push(...parseFiles(r.stdout));
    else errors.push(firstLine(r?.stderr) || `${baseName(p)} could not be attached`);
  }
  return { files, errors };
}

// Stages the clipboard's picture (Ctrl+V / Cmd+V with a picture, no text).
export async function stagePaste(run = execFleetctl) {
  let r;
  try { r = await run(["chat", "paste", ...thumbArgs(), "--json"], { timeout: 30000, urgent: true }); } catch (e) { r = { code: 1, stderr: String(e?.message ?? e) }; }
  if (r?.code === 0) return { files: parseFiles(r.stdout), errors: [] };
  return { files: [], errors: [firstLine(r?.stderr) || "The clipboard holds no picture."] };
}

// The staged files as the spacedock's machine has them: the same files on this machine, or carried to `fleet` (one
// call per file; the answer names the path there). { files, error }.
export async function deliverFiles(staged, fleet, run = execFleetctl) {
  if (!fleet || fleet === "local") return { files: staged, error: null };
  const out = [];
  for (const f of staged) {
    let r;
    const args = ["--fleet", String(fleet), "chat", "attach", String(f.path), ...(f.id ? ["--id", String(f.id)] : []), "--json"];
    try { r = await run(args, { timeout: 180000, urgent: true }); } catch (e) { r = { code: 1, stderr: String(e?.message ?? e) }; }
    const got = r?.code === 0 ? parseFiles(r.stdout)[0] : null;
    if (!got?.path) return { files: out, error: `${f.name} did not reach ${fleet}: ${firstLine(r?.stderr) || "no answer"}` };
    out.push({ ...f, path: got.path, size: got.size ?? f.size });
  }
  return { files: out, error: null };
}

// Task P31.SS1.SH1.T36: a file named by a chat line that is not on this machine. `fleetctl chat fetch` (src/chat-fetch.ts)
// brings it into a folder of its own in this machine's temporary folder: { path, from, fetched } or { error }. `from`: the
// machine the line came from, or null. The path goes as hexadecimal: it is a stranger's words, and never part of a command.
export async function fetchFile(path, from, run = execFleetctl) {
  let r;
  try {
    const hex = encodeURIComponent(String(path)).replace(/%([0-9A-F]{2})|([^%])/g, (_m, byte, c) => (byte ?? c.charCodeAt(0).toString(16).padStart(2, "0")).toLowerCase());
    r = await run(["chat", "fetch", "--hex", hex, ...(from ? ["--from", String(from)] : []), "--json"], { timeout: 180000, urgent: true });
  } catch (e) { r = { code: 1, stderr: String(e?.message ?? e) }; }
  let got = null;
  try { got = r?.code === 0 ? JSON.parse(String(r.stdout ?? "")) : null; } catch {}
  return typeof got?.path === "string" ? got : { error: firstLine(r?.stderr) || `${baseName(path)} could not be fetched.` };
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./attachments.js";
import { registerMod } from "./modreg.js";
registerMod("attachments", SELF_MOD);
