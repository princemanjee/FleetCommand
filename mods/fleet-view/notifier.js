// Notifier: tells you (Herdr notification) only about things that need you — a new message or
// question to "ty" (supervisor give-ups arrive this way too) and a task an agent marked Blocked.
// A live agent waiting for input is not repeated here: Herdr notifies about that itself.
// Every 10 s at most one notification ("3 new items need you"); clicking it opens the Mailbox
// (action "fleet-view.mailbox", handled by nextCommand below). Ids seen are kept in memory and
// seeded silently on the first run (and after demo mode), and an item older than the last look is no news, so old items never pop up.
// Off with the bell in the Mailbox (mailbox.json "notify"); nothing in demo mode.
import { notify, nextCommand, setShared } from "herdr";
import { demo, openMailbox, showCenter, claimJob, repeat, liveAgent, termAction, idleGate, lendTimer, storeHeardAt } from "./lib.js";
import { waitsOnYou } from "./counts.js";
import { oneLine } from "./answershape.js";
import { loadMailbox, notifyOn } from "./mailbox.js";

const EVERY = 10000;
let started = false;

const needsYou = (it) => !it.auto && (it.kind === "msg" || it.kind === "ask" || it.kind === "approval" || (it.kind === "task" && it.status === "blocked"));

export function startNotifier(cx) {
  // One command loop and one check timer per process: an old build's loop would race this one for
  // every command (and run the old palette code); it exits at its next command once superseded.
  const alive = claimJob("notifier");
  // This loop lives as long as the window: it lends its timer to work outside any view (lib.js later, task P10.SS1.SH1.T223).
  lendTimer(cx, alive);
  started = true;
  let busy = false;
  cx.spawn(async () => {
    for (;;) {
      const c = await nextCommand();
      if (!alive()) return;
      if (c === "mailbox") { openMailbox(); showCenter("mp-view"); }
      // Palette and its actions: "fleet-view.palette" (Ctrl+K), "fleet-view.waiting" (Ctrl+J), …
      else modOf("palette", () => import("./palette.js")).then((m) => m.runCommand(c)).catch(() => {});
    }
  });
  const gate = idleGate(EVERY, 60000); // backs off while nothing changes; a hidden window checks once a minute (plan task 152)
  repeat(cx, EVERY, (cx) => {
    if (busy || !gate()) return;
    busy = true;
    cx.spawn(async () => { try { await check(); } catch {} busy = false; });
  }, alive);
}

// Worth a notice though it is not from the last minutes: what waits for an answer, and a blocked Task.
const waits = (it) => it.kind === "task" || waitsOnYou(it);
/**
 * What the notice says of several new items. Only what waits for an answer is said to need you, as every "Needs you" counts it: a
 * blocked Task about outside work does (`owner`, counts.js waitsOnOwner); a plain message, one about a decision the Decisions page
 * holds, and any other blocked Task do not (task P30.SS2.SH4.T6).
 */
export function newsTitle(news) {
  const n = news.filter((it) => (it.kind === "task" ? it.owner : waitsOnYou(it))).length, b = news.filter((it) => it.kind === "task" && !it.owner).length, m = news.length - n - b;
  return [n && `${n} new item${n === 1 ? " needs" : "s need"} you`, b && `${b} Task${b === 1 ? "" : "s"} blocked`, m && `${m} new message${m === 1 ? "" : "s"}`].filter(Boolean).join(" · ");
}
/** The title of a notice about one item. A Task without an agent is named as a Task, never "unassigned". */
export const oneTitle = (one) => (one.kind === "task" && one.owner ? "A blocked Task waits on you" : one.kind === "task" ? (one.from && one.from !== "unassigned" ? `${one.from} is blocked` : "A Task is blocked")
  : one.kind === "ask" ? `${one.from} asks you` : one.kind === "approval" ? `${one.from} needs your approval` : `Message from ${one.from}`);

// What was written this long before the last look may reach the window only after it (a watcher's pass, a slow machine).
const LATE_MS = 10 * 60 * 1000;
/**
 * What is new since the last look (task P30.SS1.SH1.T32). An id not seen before is not enough: when the store came back, 63 old
 * items came into the list at once and were called new. So one is news only when it was written after the time up to which
 * the last look could see; a plain message only when it is recent. One that was snoozed and is back is always news.
 * look({ items, done, snooze }, now, heard): the news. `heard`: up to when the look sees everything (ms, or null: not known).
 */
export function createNews() {
  let seen = null, upTo = null;
  let dozing = new Set(); // ids snoozed at the last look: when one comes back it is news again (Linear snooze)
  return {
    reset() { seen = null; },
    look({ items, done, snooze }, now = Date.now(), heard = now) {
      const fresh = items.filter((it) => needsYou(it) && !done.has(it.id));
      const woke = new Set(fresh.filter((it) => dozing.has(it.id)));
      dozing = new Set(Object.keys(snooze ?? {}));
      const first = !seen, from = (upTo ?? now) - LATE_MS;
      seen ??= new Set();
      const isNews = (it) => {
        const at = Date.parse(it.ts ?? "");
        return !seen.has(it.id) && at >= from && (waits(it) || at >= now - LATE_MS);
      };
      const news = first ? [] : fresh.filter((it) => woke.has(it) || isNews(it));
      for (const it of items) seen.add(it.id);
      upTo = heard ?? upTo ?? now;
      return news;
    },
  };
}
const NEWS = createNews();
// The lists are worked out a slice at a time, so the first looks after a break may still be of the old ones.
const SETTLE_MS = 60 * 1000;
let awayAt = 0, heardAt = null;

async function check() {
  if (demo()) { NEWS.reset(); return; }
  const now = Date.now(), heard = storeHeardAt(now);
  if (heard !== now) awayAt = now;
  if (heard !== now || now - awayAt >= SETTLE_MS) heardAt = heard;
  const news = NEWS.look(await loadMailbox(), now, heardAt); // its done also holds snoozed ids
  if (!news.length || !notifyOn()) return;
  setShared("mp.notice", { at: now, n: news.length, title: newsTitle(news) }); // the last one raised, for a proof
  const one = news.length === 1 ? news[0] : null;
  const name = (it) => it.proj?.loose ? it.proj.agents?.[0]?.name ?? it.proj.name : it.proj?.name ?? it.slug;
  notify({
    title: one ? oneTitle(one) : newsTitle(news),
    body: one
      ? `${name(one)}: ${oneLine(one.text)}`.slice(0, 240)
      : [...new Set(news.map(name))].join(", "),
    level: news.some((it) => it.kind !== "msg") ? "warning" : "info",
    timeout: 10000,
    action: (one && termAction(one.proj ? liveAgent(one.proj, one.from) : null)) || { name: "fleet-view.mailbox" },
  });
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./notifier.js";
import { registerMod, modOf } from "./modreg.js";
registerMod("notifier", SELF_MOD);
