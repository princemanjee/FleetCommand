// The file paths and web links in a decision's words, and the Markdown that shows those words as they are
// (task P4.SS1.SH1.T8). Pure (no UI imports), so selectable.js and the tests both use it.

// A path in quotes or backticks may hold spaces; a bare one ends at the first space.
const QUOTED = /(["'`])((?:[A-Za-z]:[\\/]|\\\\|~[\\/]|\.{1,2}[\\/]|\/)[^"'`\n]*)\1/g;
const URL_RE = /\bhttps?:\/\/[^\s<>"'`]+/gi;
// A bare candidate: anything with a slash or backslash in it, from a space or an opening mark to the next one.
const BARE = /(?<=^|[\s([{<"'`=])(?:[A-Za-z]:[\\/]|\\\\|~[\\/]|\.{0,2}[\\/])?[\w.@+$-]*(?:[\\/][\w.@+$-]*)*(?::\d+(?::\d+)?|#[\w.-]+)?/g;

// Trailing punctuation belongs to the sentence, and a closing bracket too unless the link opened it.
function trimEnd(s) {
  let out = s;
  for (;;) {
    const c = out.at(-1);
    if (".,;:!?*_".includes(c)) out = out.slice(0, -1);
    else if (c === ")" && out.split("(").length < out.split(")").length) out = out.slice(0, -1);
    else if ((c === "]" && !out.includes("[")) || (c === "}" && !out.includes("{"))) out = out.slice(0, -1);
    else return out;
  }
}

// Is a bare word with a slash really a path? "and/or", "10/12" and "/ship" are not.
function looksLikePath(s) {
  if (/^[A-Za-z]:[\\/]/.test(s)) return true;
  if (/^\\\\[\w.$-]+\\[\w.$-]+/.test(s)) return true;
  if (/^(~|\.{1,2})[\\/][\w.@$-]/.test(s)) return true;
  if (!/[\\/]/.test(s)) return false;
  const bare = s.replace(/(:\d+(:\d+)?|#[\w.-]+)$/, "");
  const parts = bare.split(/[\\/]/).filter(Boolean);
  if (parts.length === 0) return false;
  // A file with an extension that has a letter in it (src/cli.ts, docs\adr\0001.md).
  const file = /[\w@+$-]\.(?=[A-Za-z0-9]{0,7}[A-Za-z])[A-Za-z0-9]{1,8}$/.test(parts.at(-1)) && !/[\\/]$/.test(bare);
  if (bare.startsWith("/")) return parts.length >= 2;
  if (parts.length < 2) return /^\.[A-Za-z][\w-]+[\\/]$/.test(bare); // ".scratch/"
  return file || /^\.[A-Za-z]/.test(parts[0]);
}

// Task P4.SS1.SH1.T10: Herdr stops a view's draw after about 50 ms of script time ("This view could not be
// re-rendered ... interrupted"), and these scans ran three times for every text on every draw of the Decisions
// page, so on a page with many decisions it never drew at all. Now a text is scanned once and remembered, and a
// text with no slash or backslash is not scanned: every link and path has one.
const KEEP = 4000;
const scanned = new Map();
const marked = new Map();
const NONE = Object.freeze([]);
let scans = 0;
function remember(map, key, make) {
  let v = map.get(key);
  if (v === undefined) {
    if (map.size >= KEEP) map.clear();
    v = make();
    map.set(key, v);
  }
  return v;
}

/** How many texts were scanned for links and paths so far (a draw that scans none costs almost nothing). */
export const scanCount = () => scans;

/**
 * The links and paths in `text`, in order: [{kind: "url"|"path", text, start, end}]. The same text gives the
 * same array, kept for later draws: do not change it.
 */
export function findRefs(text) {
  const s = String(text ?? "");
  if (!/[\\/]/.test(s)) return NONE;
  return remember(scanned, s, () => scan(s));
}

function scan(s) {
  scans += 1;
  const found = [];
  const add = (kind, start, value) => {
    const end = start + value.length;
    if (value && !found.some((r) => start < r.end && end > r.start)) found.push({ kind, text: value, start, end });
  };
  for (const m of s.matchAll(URL_RE)) {
    const v = trimEnd(m[0]);
    if (/^https?:\/\/[^/]/i.test(v)) add("url", m.index, v);
  }
  for (const m of s.matchAll(QUOTED)) if (looksLikePath(m[2])) add("path", m.index + 1, m[2]);
  for (const m of s.matchAll(BARE)) {
    const v = trimEnd(m[0]);
    if (v && looksLikePath(v)) add("path", m.index, v);
  }
  return found.sort((a, b) => a.start - b.start);
}

/** The links and paths of several texts, each once. */
export function allRefs(texts) {
  const seen = new Map();
  for (const t of texts) for (const r of findRefs(t)) if (!seen.has(r.text)) seen.set(r.text, { kind: r.kind, text: r.text });
  return [...seen.values()];
}

// Every ASCII punctuation mark escaped, so Markdown shows it as typed.
const escape = (s) => s.replace(/[!-/:-@[-`{-~]/g, "\\$&");

/**
 * Markdown that reads exactly as `text` does, with its paths and links clickable: the link target is "fc:<n>",
 * the n-th of `refs`. Line breaks are hard breaks and a line's leading spaces are kept.
 */
export function toMarkdown(text, refs = findRefs(text)) {
  const s = String(text ?? "").replace(/\r\n?/g, "\n").replace(/\t/g, "    ");
  const found = refs.length ? findRefs(s) : NONE;
  let at = 0;
  let out = "";
  for (const r of found) {
    const n = refs.findIndex((x) => x.text === r.text);
    if (n < 0) continue;
    out += `${escape(s.slice(at, r.start))}[${escape(r.text)}](fc:${n})`;
    at = r.end;
  }
  out += escape(s.slice(at));
  return out.split("\n").map((l) => l.replace(/^ +/, (sp) => "&#32;".repeat(sp.length))).join("\\\n");
}

/** `text`'s links and paths and its Markdown (`toMarkdown`), worked out once per text and kept for later draws. */
export function markdownOf(text) {
  const raw = String(text ?? "");
  return remember(marked, raw, () => {
    const refs = findRefs(raw);
    return { refs, md: toMarkdown(raw, refs) };
  });
}

// Files that only show something when opened. Anything else (programs, scripts, unknown kinds) is shown in its
// folder instead: these words come from agents, and a click must never run what they name.
const OPENABLE = new Set(
  "md markdown txt log json jsonl toml yaml yml xml csv tsv ini cfg conf lock diff patch ts tsx jsx css scss html htm svg png jpg jpeg gif webp bmp pdf rs go c h cpp hpp java kt swift cs sql".split(" "),
);

const WIN_ABS = /^([A-Za-z]:[\\/]|\\\\)/;

/**
 * What a click on a path does here: {action: "open"|"reveal", path} or {action: "none", why}.
 * `root`: the decision's spacedock folder; `os`: "windows"|"macos"|"linux"; `home`: this user's folder.
 */
export function pathTarget(text, { root = "", os = "windows", home = "", fleet = "local" } = {}) {
  const none = (why) => ({ action: "none", why });
  if (fleet && fleet !== "local") return none(`That file is on ${fleet}, not this computer.`);
  // The line number or anchor is for the reader; the file is what opens.
  let p = String(text).replace(/(?<=[^:\\/])(:\d+(:\d+)?|#[\w.-]+)$/, "");
  if (p.startsWith("\\\\") || p.startsWith("//")) return none("A network path is not opened from here.");
  if (/^~[\\/]/.test(p)) p = `${home}/${p.slice(2)}`;
  const win = os === "windows";
  if (WIN_ABS.test(p) && !win) return none("That is a Windows path; this computer is not Windows.");
  if (p.startsWith("/") && win) {
    // Git Bash writes C:\x as /c/x.
    const m = /^\/([A-Za-z])\/(.*)$/.exec(p);
    if (!m) return none("That is a macOS or Linux path; this computer runs Windows.");
    p = `${m[1].toUpperCase()}:/${m[2]}`;
  }
  if (!p.startsWith("/") && !WIN_ABS.test(p)) {
    if (!root) return none("It is not known which folder this path starts from.");
    p = `${String(root).replace(/[\\/]+$/, "")}/${p.replace(/^\.[\\/]/, "")}`;
  }
  p = win ? p.replace(/\//g, "\\") : p.replace(/\\/g, "/");
  p = p.replace(/(?<=[^:\\/])[\\/]+$/, "");
  const ext = /\.([A-Za-z0-9]+)$/.exec(p.split(/[\\/]/).at(-1))?.[1]?.toLowerCase();
  return { action: ext && OPENABLE.has(ext) ? "open" : "reveal", path: p };
}

// ------------------------------------------------------------ files in the chat's words (task P31.SS1.SH1.T36)
// Office files (none that can hold macros), sound, film and archives: opened by the viewer the computer has, as OPENABLE.
const VIEWED = new Set("tif tiff heic avif ico doc docx xls xlsx ppt pptx odt ods odp rtf epub ipynb mp4 mov mkv webm mp3 wav m4a flac ogg zip".split(" "));
/** Whether a click may open a file of this name; any other may be a program, and its folder is shown instead. */
export function onlyShows(name) {
  const ext = /\.([A-Za-z0-9]+)$/.exec(String(name ?? ""))?.[1]?.toLowerCase();
  return Boolean(ext) && (OPENABLE.has(ext) || VIEWED.has(ext));
}

/** A path from the root of a disk or from the home folder: it says where the file is without a folder to start from. */
export const isFullPath = (s) => /^(?:[A-Za-z]:[\\/]|~[\\/]|\/(?!\/))/.test(String(s ?? ""));
/** The file a full path in words names: without the line number or heading after it. */
export const fileOfRef = (s) => String(s).replace(/(?<=[^:\\/])(?::\d+(?::\d+)?|(?<=\.\w+)#[\w-]+)$/, "");
const fileRefs = (s) => findRefs(s).filter((r) => r.kind === "path" && isFullPath(r.text));

const plainFiles = new Map();
/** As `markdownOf`, with only the full paths clickable; null when `text` has none. */
export function filesMarkdown(text) {
  const raw = String(text ?? "");
  if (!/[\\/]/.test(raw)) return null;
  return remember(plainFiles, raw, () => {
    const refs = fileRefs(raw);
    return refs.length ? { refs, md: toMarkdown(raw, refs) } : null;
  });
}

// What is no plain word of an answer: a code span, a link that is written as one.
const TAKEN = /`+[^`\n]*`+|!?\[[^\]\n]*\]\([^)\n]*\)/g;
const HELD = /\uE000(\d+)\uE001/g;
const heldFiles = new Map();
/**
 * An answer with a mark in the place of each full path in its words, as long as the path, so the answer's shape (its tables)
 * is worked out as if the path stood there: { text, paths }, or null when there is none. A code span that is a path and
 * nothing else counts; one with more in it (a command) and a code block do not. `fileLinks` puts the links in.
 */
export function holdFiles(text) {
  const raw = String(text ?? "");
  if (!/[\\/]/.test(raw) || /[\uE000\uE001]/.test(raw)) return null;
  return remember(heldFiles, raw, () => {
    const paths = [];
    const mark = (path, length) => `\uE000${String(paths.push(path) - 1).padStart(Math.max(1, length - 2), "0")}\uE001`;
    const words = (s) => {
      let out = "", at = 0;
      for (const r of fileRefs(s)) { out += s.slice(at, r.start) + mark(r.text, r.text.length); at = r.end; }
      return out + s.slice(at);
    };
    let fence = null;
    const lines = raw.split("\n").map((line) => {
      const open = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
      if (fence) { if (open?.startsWith(fence)) fence = null; return line; }
      if (open) { fence = open; return line; }
      let out = "", at = 0;
      for (const m of line.matchAll(TAKEN)) {
        const code = /^`([^`]+)`$/.exec(m[0])?.[1]?.trim();
        const whole = code && fileRefs(`"${code}"`)[0]?.text === code;
        out += words(line.slice(at, m.index)) + (whole ? mark(code, m[0].length) : m[0]);
        at = m.index + m[0].length;
      }
      return out + words(line.slice(at));
    });
    return paths.length ? { text: lines.join("\n"), paths } : null;
  });
}
/** The Markdown of an answer from `holdFiles` with a link for each mark: "fc:<n>", the n-th of `paths`. */
export const fileLinks = (md, paths) => md.replace(HELD, (_m, n) => `[${escape(paths[Number(n)] ?? "")}](fc:${Number(n)})`);

/** The arguments the system's opener (lib.js `openerFor`) takes to carry out a `pathTarget`. */
export function openArgs({ action, path }, os) {
  if (action === "open") return [path];
  // Two words: joined, a path with a space is quoted along with the flag and Explorer opens Documents instead.
  if (os === "windows") return ["/select,", path];
  if (os === "macos") return ["-R", path];
  return [path.replace(/\/[^/]*$/, "") || "/"];
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./textrefs.js";
import { registerMod } from "./modreg.js";
registerMod("textrefs", SELF_MOD);
