// The last lines read of every machine's copy of a conversation, kept on this computer (task P30.SS1.SH1.T96).
//
// On 26 Dec 2026 an update gave the window a new script runtime, and the lines of the other two machines were gone from the
// owner's chat: they were held in memory only, and the saved list (chatsaved.js) was written again without them by the first
// read that could not reach them. Here each copy's lines are kept by themselves: a read adds to them and never takes one
// away, so a machine that cannot be reached, a trimmed chat file or a restart leaves no line out.
//
// Written under the mod's own folder (`<app home>/mods/fleet-view/.gen/chat-kept/<conversation>.json`): mods write only there.
import { appHome, readTextFile } from "herdr";
import * as fs from "./safefs.js";
import { savedKey, savedList, sig } from "./chatsaved.js";

/** Of the lines that are not the main chat's (Ship reports, other agents), the newest this many of a copy are kept. */
export const KEPT_OTHERS = 200;
/** A file stays under this many characters: under the app's 1 MiB read even at 3 bytes a character. */
export const KEPT_CHARS = 320 * 1024;
const VOICESET = new Set(["ty", "first-mate", "director", "orchestrator"]);
// Task P30.SS2.SH1.T13: by name without case, as chat.js sameName reads it.
const VOICES = { has: (from) => VOICESET.has(String(from ?? "").toLowerCase()) };

const dir = () => `${String(appHome()).replace(/\\/g, "/")}/mods/fleet-view/.gen/chat-kept`;
export const keptFile = (id) => `${dir()}/${String(id).replace(/[^A-Za-z0-9._-]/g, "_").slice(-120)}.json`;

const idOf = (e) => (e.id != null ? `id:${e.id}` : `at:${e.ts}|${e.kind ?? e.type}|${e.from}|${e.to}|${e.text}`);
/** The lines of both lists, oldest first, each once; where both hold one, as `newer` has it. */
export function joinEvents(older, newer) {
  const all = new Map();
  for (const e of [...(older ?? []), ...(newer ?? [])]) if (e) all.set(idOf(e), e);
  return [...all.values()].map((e, n) => ({ e, n })).sort((a, b) => String(a.e.ts ?? "").localeCompare(String(b.e.ts ?? "")) || a.n - b.n).map((x) => x.e);
}
/** What is kept of a copy: the main chat's voices whole, the rest its newest `others`. */
export function keptOf(events, others = KEPT_OTHERS) {
  const list = savedList(events, Number.POSITIVE_INFINITY);
  const rest = list.filter((e) => !VOICES.has(e.from));
  const drop = new Set(rest.slice(0, Math.max(0, rest.length - others)));
  return list.filter((e) => !drop.has(e));
}

// file -> { copies: Map<slug, events>, load, sig, busy }
const K = (globalThis.__fvChatKept ??= new Map());
const sigOf = (copies) => [...copies].map(([s, l]) => `${s}|${sig(l)}`).join("\n");

function entry(id) {
  let k = K.get(keptFile(id));
  if (!k) {
    k = { copies: new Map(), sig: "", busy: null };
    K.set(keptFile(id), k);
    // readTextFile, not fs: the app's fs reads only inside the home folder, and an app home may be outside it.
    k.load = (async () => {
      try {
        const o = JSON.parse((await readTextFile(keptFile(id))) ?? "null");
        for (const [slug, events] of Object.entries(o?.copies ?? {})) if (Array.isArray(events)) k.copies.set(slug, events);
        k.sig = sigOf(k.copies);
      } catch {}
    })();
  }
  return k;
}

/** The file's text: under KEPT_CHARS by dropping the other agents' lines first, then the oldest of the First Mate and Director; the owner's last. */
export function keptText(id, copies) {
  const text = (f) => JSON.stringify({ v: 1, id, copies: Object.fromEntries([...copies].map(([s, l]) => [s, f(l)])) });
  let body = "";
  for (const n of [KEPT_OTHERS, 50, 0]) if ((body = text((l) => keptOf(l, n))).length < KEPT_CHARS) return body;
  for (const n of [400, 200, 100, 0]) {
    const cut = (l) => { const said = l.filter((e) => VOICES.has(e.from) && e.from !== "ty").slice(n ? -n : l.length); const keep = new Set(said); return l.filter((e) => e.from === "ty" || keep.has(e)); };
    if ((body = text(cut)).length < KEPT_CHARS) return body;
  }
  for (let n = 400; n > 0; n = Math.floor(n / 2)) if ((body = text((l) => l.filter((e) => e.from === "ty").slice(-n))).length < KEPT_CHARS) return body;
  return null;
}

async function write(id, k) {
  if (k.busy) return k.busy;
  k.busy = (async () => {
    try {
      for (let now = sigOf(k.copies); now !== k.sig; now = sigOf(k.copies)) {
        const body = keptText(id, k.copies);
        if (body === null) return;
        await fs.mkdir(dir(), { recursive: true }).catch(() => {});
        await fs.writeFile(keptFile(id), body);
        k.sig = now;
      }
    } catch {} finally { k.busy = null; }
  })();
  return k.busy;
}

/**
 * The parts of conversation `id` as read now ([{ slug, events }]) with every line kept of them before; a copy that is kept and
 * was not among them comes too, marked `kept`. What was read is kept from now on; the chat puts it on disk (saveKept).
 */
export async function withKept(id, parts) {
  const k = entry(id);
  await k.load;
  const seen = new Set();
  const out = parts.map((p) => {
    const slug = savedKey(p.slug), had = k.copies.get(slug);
    seen.add(slug);
    const events = had?.length ? joinEvents(had, p.events) : p.events;
    if (p.events.length) k.copies.set(slug, keptOf(events));
    return { ...p, events };
  });
  for (const [slug, events] of k.copies) if (!seen.has(slug) && events.length) out.push({ slug, events, kept: true });
  return out;
}
/** Puts what conversation `id` holds on disk, when it changed since the last time. */
export async function saveKept(id) {
  const k = K.get(keptFile(id));
  if (k) await write(id, k);
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./chatkept.js";
import { registerMod } from "./modreg.js";
registerMod("chatkept", SELF_MOD);
