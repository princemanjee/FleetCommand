// Spend and usage panel (view kind "spend", shared("mp.view") = { kind: "spend" }). The data is one call,
// `fleetctl spend panel --json` (src/spend-panel.ts): today's StarFleet Command spend, so the big number is
// the same total `fleetctl spend --period today --json` prints. Below it: bars of that spend by spacedock,
// Ship, rank and task (charts.js ring, the dash cards and chips), each Ship's shield as a ring, and Claude Code
// and Codex usage from the session logs, with the part that did not pass through StarFleet Command marked.
import { div } from "gpui-kit";
import { setShared } from "herdr";
import { h_flex, v_flex } from "gpui-base";
import { T } from "./tokens.js";
import { runRefresh } from "./pagerefresh.js";
import { hp, sharedRead, liveSpendRead, liveSpendRev, liveUsable, liveJoined, isLocalFleet, showCenter, card, cardHeader, empty, OK, WARN, BAD, INFO, fmtTok, machineShort, fleetLabel, fleetOrder, lastKnown, liveNews, view } from "./lib.js";
import { drawRead, drawn } from "./drawpace.js";
import { ring } from "./charts.js";
import { asOfText } from "./chatsaved.js";
import { skeleton } from "./ide.js";
import { ALL, selectedFleet, targetFleets, loadFleetChoices, mergeSpendPanels, fleetBar } from "./fleetsel.js";

const DIMS = [["spacedock", "Spacedock"], ["ship", "Ship"], ["rank", "Rank"], ["task", "Task"], ["workflow", "Workflow"]];
const S = (globalThis.__fvSpend ??= { panel: null, err: null, at: 0, loading: false, by: "ship", sel: null, logs: null, logsWeek: null, logsMonth: null, outside: null, outsideWeek: null, outsideMonth: null });
// P8.SS1.SH1.T47: spend since the first record (`fleetctl spend --period history --json`), read apart from the
// panel and kept 10 minutes: fleetctl keeps its MemPalace read for days, so this never searches MemPalace.
const H = (globalThis.__fvSpendHist ??= { hist: null, err: null, at: 0, loading: false, sel: null });
export const HISTORY_TTL = 600000;
// Bug B19: the money of the whole fleet, whatever the fleet selector says. The selector's choice is saved on each
// machine (shared "mp.fleet"), and the Dashboard, the status line, a spacedock's Overview and the Machines page
// have no selector of their own, yet their money followed it: the PC, left on "This fleet" on some other page,
// showed ~$994 this week and ~$4,922 since 2023 while the Mac, on "All fleets", showed ~$1,124 and ~$8,703. Those
// pages now read every fleet that can be reached. The Spend page, which has the selector on it, still follows it.
// With the selector on "All fleets" the two reads are one (S and H); else the whole fleet has a read of its own.
const SA = (globalThis.__fvSpendAll ??= { panel: null, err: null, at: 0, loading: false, sel: null, logs: null, logsWeek: null, logsMonth: null, outside: null, outsideWeek: null, outsideMonth: null });
const HA = (globalThis.__fvSpendHistAll ??= { hist: null, err: null, at: 0, loading: false, sel: null });
export const wholeSpend = () => (selectedFleet() === ALL ? S : SA);
export const wholeHistory = () => (selectedFleet() === ALL ? H : HA);
// The fleets a read is for: the whole fleet for SA and HA, the selector's choice for S and H.
const wantOf = (st) => (st === SA || st === HA ? ALL : selectedFleet());

export const usd = (n) => `$${(Number(n) || 0).toFixed(n >= 100 ? 0 : n >= 1 ? 2 : 4)}`;
// Share of a shield used, 0..100 (a Ship with no shield has none to use).
export const shieldPct = (s) => (s?.shield_usd > 0 ? Math.min(100, Math.round((100 * s.spent_usd) / s.shield_usd)) : 0);
export const shieldColor = (pct) => (pct >= 90 ? BAD : pct >= 70 ? WARN : OK);

// A failed read, told apart from the error fleetctl prints (src/spend.ts owns the wording):
// the service is down, the read is not authorised, or something else.
export const spendCase = (text) =>
  String(text ?? "").includes("not authorised") ? "unauthorised"
  : String(text ?? "").includes("not reachable") ? "down"
  : "error";
// The heading of the banner: the case names it.
// Several fleets ("local: ...; mac: ...") whose reads failed differently: each fleet's case, so "Not authorised"
// does not head a fleet whose service is down (P8.SS1.SH1.T48).
const CASE_WORDS = { unauthorised: "not authorised", down: "StarFleet Command down", error: "not read" };
export const spendErrorTitle = (err) => {
  const parts = String(err ?? "").split(/;\s+(?=[\w.-]+(?:, [\w.-]+)*: )/).map((s) => /^([\w.-]+(?:, [\w.-]+)*): ([\s\S]*)$/.exec(s)).filter(Boolean);
  const cases = new Set(parts.map((m) => spendCase(m[2])));
  if (parts.length > 1 && cases.size > 1) return `Spend not read: ${parts.map((m) => `${m[1] === "local" ? "this fleet" : m[1]} ${CASE_WORDS[spendCase(m[2])]}`).join(", ")}`;
  return spendErrorTitle1(err);
};
const spendErrorTitle1 = (err) =>
  spendCase(err) === "unauthorised" ? "Not authorised to read usage"
  : spendCase(err) === "down" ? "StarFleet Command is down"
  : "Spend could not be read";
/**
 * Failed reads ([{ fleet, err }]) as one line: machines that gave the same answer are named together and it is said once
 * (task P30.SS1.SH1.T27: "StarFleet Command is down" stood there seven times, once for each container).
 */
export function spendErrors(bad) {
  const by = new Map();
  for (const g of [...(bad ?? [])].sort((a, b) => fleetOrder(a.fleet, b.fleet))) {
    const err = String(g.err ?? "").trim();
    (by.get(err) ?? by.set(err, []).get(err)).push(fleetLabel(g.fleet));
  }
  // A part that ends in its own full stop loses it before the "; " that joins it to the next (".;" on the ROG).
  return [...by].map(([err, names], i) => `${names.join(", ")}: ${i < by.size - 1 ? err.replace(/\.+$/, "") : err}`).join("; ");
}
// The body of the banner: the error fleetctl printed, which carries what to run.
export const spendBannerText = (err) => String(err ?? "");
// "Spend cannot be read" only when no spend is shown (task P30.SS2.SH3.T1: it stood over ~$289 spent today).
export const spendKicker = (st) => (st.panel || st.logs?.tokens ? "Some spend is not read" : "Spend cannot be read");
// Where other machines were read, the heading names the ones that were not: "StarFleet Command is down" alone read as
// all of it (task P30.SS2.SH1.T14). A heading for mixed cases names them already.
export const bannerTitle = (st, err) => {
  const title = spendErrorTitle(err);
  return st.panel && st.failed?.length && !title.startsWith("Spend not read:") ? `${title} on ${st.failed.join(", ")}` : title;
};
export const spendBanner = (t, err, st = S) =>
  card(t, "mp-sp-err")
    .child(cardHeader(t, bannerTitle(st, err), null, spendKicker(st)))
    .child(empty(t, spendBannerText(err)));
// The big number of the total card: dollars, or the plain word for an empty day.
export const spendTotalText = (panel) =>
  panel.total.requests > 0 ? usd(panel.total.cost_usd) : "No spend yet today";

// The line under the day's figure. An empty day says what it counts: it stood under a tile with dollars of today that
// went round StarFleet Command (task P30.SS2.SH1.T14).
export const requestsLine = (total) =>
  `${total.requests} request${total.requests === 1 ? "" : "s"}${total.requests ? "" : " through StarFleet Command"} · ${fmtTok(total.input)} in · ${fmtTok(total.output)} out`
  + (total.local_requests ? ` · ${total.local_requests} local, not priced` : "");

// T23: when StarFleet Command cannot be read (down, or not authorised) the page still has the session logs, which
// hold what Claude Code and Codex used. `usages` are `fleetctl usage --since <day> --json` reports, one per fleet.
// `since` (default `day`) widens it to the days since..day: the week's estimate (P8.SS1.SH1.T42).
export function logSpend(usages, day, since = day) {
  const agents = new Map();
  const unpriced = [];
  let costUsd = 0;
  for (const u of usages ?? []) {
    for (const d of (u?.days ?? []).filter((x) => x.day >= since && x.day <= day)) {
      for (const [agent, t] of Object.entries(d.agents ?? {})) {
        const cur = agents.get(agent) ?? { agent, log_tokens: 0, log_cost_usd: 0, gateway_tokens: 0, outside_tokens: 0, outside_gateway: false };
        cur.log_tokens += (t.input ?? 0) + (t.output ?? 0);
        cur.log_cost_usd += t.costUsd ?? 0;
        cur.outside_tokens = cur.log_tokens;
        cur.outside_gateway = cur.log_tokens > 0;
        agents.set(agent, cur);
        costUsd += t.costUsd ?? 0;
        for (const m of t.unpriced ?? []) if (!unpriced.includes(m) && m !== "<synthetic>") unpriced.push(m);
      }
    }
  }
  const list = [...agents.values()];
  return { day, costUsd, tokens: list.reduce((n, a) => n + a.log_tokens, 0), unpriced, agents: list };
}
// P10.SS1.SH1.T7 (bug B6): a fleet whose panel WAS read still has usage that never passed through StarFleet
// Command (since T80 Claude Code and Codex launch on their own logins). That fleet's `fleetctl usage` report, with
// the agents the gateway carried any of today (panel agents with gateway_tokens > 0) taken out, so what the
// gateway priced is not counted twice. The rest is the session-log estimate of what went round the gateway.
// The panel's agents are `day`'s (today's; else the report's newest): only that day is taken out. Taken out of every
// day, one request today left a week and a month of logs uncounted, $2.00 beside $15.68 since (task P30.SS2.SH1.T14).
export function outsideUsage(usage, panelAgents, day) {
  const routed = new Set((panelAgents ?? []).filter((a) => (Number(a?.gateway_tokens) || 0) > 0).map((a) => a.agent));
  if (!usage) return null;
  const today = day ?? (usage.days ?? []).map((d) => d.day).sort().pop();
  return {
    ...usage,
    days: (usage.days ?? []).map((d) => (d.day === today ? { ...d, agents: Object.fromEntries(Object.entries(d.agents ?? {}).filter(([k]) => !routed.has(k))) } : d)),
  };
}
// Today as the session logs count it: the local calendar day (src/session-logs.ts). P1.SS2.SH1.T10: the UTC day
// was asked for, so on the Mac (CST) from 18:00 the estimate read tomorrow and said "No usage in the logs today".
export const localDay = (now = new Date()) =>
  `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
// The first local day of the 7-day week ending today (the day 6 days before), as the session logs count days.
export const localWeekStart = (now = new Date()) => localDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6, 12));
// The first UTC day of the 7-day week ending with `day`, as fleetctl spend panel counts it (src/spend-panel.ts weekStart).
export const utcWeekStart = (day) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 6);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
};
// The first local day of this month (P8.SS1.SH1.T47), as the session logs count days.
export const localMonthStart = (now = new Date()) => localDay(new Date(now.getFullYear(), now.getMonth(), 1, 12));
// The first UTC day of the month of `day`, as fleetctl spend panel counts it (src/spend-panel.ts monthStart).
export const utcMonthStart = (day) => `${String(day).slice(0, 8)}01`;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
// "2023-09-18" -> "18 Sep 2023"; "" for no date.
export const fmtDay = (d) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(d ?? ""));
  return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : "";
};
/** The gateway's days as a tile has room for: "23–29 Dec UTC", "28 Nov–4 Dec UTC". Both dates in full were cut off beside the chat. */
export const utcSpan = (from, to) => {
  const [a, b] = [from, to].map((d) => fmtDay(d).split(" "));
  if (!a[0] || !b[0]) return `${from} to ${to} UTC`;
  if (from === to) return `${b[0]} ${b[1]} UTC`;
  return `${a[0]}${a[1] === b[1] ? "" : ` ${a[1]}`}–${b[0]} ${b[1]} UTC`;
};
// The big number: the estimate, or the plain reason there is none.
export const logSpendText = (r) =>
  r.tokens === 0 ? "No usage in the logs today"
  : r.costUsd === 0 && r.unpriced.length ? "Cannot be worked out"
  : `~${usd(r.costUsd)}`;
// The line under it: what the number is, and what it leaves out.
export const logSpendNote = (r) =>
  `Estimate from the session logs at list price, not what was paid (a subscription has no per-token bill).`
  + (r.unpriced.length ? ` There is no per-token price for ${r.unpriced.join(", ")}, so that usage is not counted.` : "");

function logCard(t, r) {
  return card(t, "mp-sp-logtotal").child(cardHeader(t, "Spend today", null, `${r.day} · from session logs`))
    .child(v_flex().px(T.pad.card).pb(T.pad.card).gap(T.sp.xs)
      .child(div().text_size(T.text.xl).font_semibold().text_color(r.tokens === 0 ? t.dim : t.foreground).child(logSpendText(r)))
      .child(div().text_size(T.text.sm).text_color(t.dim).child(logSpendNote(r))));
}

// Whether a usage read of this machine's copy is still missing: a sum of nothing is then not $0 (task P30.SS1.SH1.T13).
const usageMissing = (fleet) => liveJoined() && Boolean(liveSpendRead(fleet, "usage").missing);
/** Whether the session logs behind the totals are still to be read: a machine's are missing, or the first read is not done. */
export const usageUnread = (names, ok, raw) => names.some(usageMissing) || (ok.length > 0 && !raw);
const WAIT = { value: "…", sub: "reading spend", tone: "wait" };
const isMoney = (tile) => /[1-9]/.test(tile.value);
/** Name each machine once: short tag when distinct, its own name when two share a tag (e.g. two Macs). */
export function machineNames(list) {
  const unique = [];
  const seen = new Set();
  for (const f of list ?? []) {
    const label = fleetLabel(f);
    if (!label || seen.has(label)) continue;
    seen.add(label);
    unique.push({ label, short: machineShort(f) });
  }
  const counts = new Map();
  for (const x of unique) counts.set(x.short, (counts.get(x.short) ?? 0) + 1);
  return unique.map((x) => (counts.get(x.short) > 1 ? x.label : x.short)).join(", ");
}
// Task P30.SS2.SH4.T6: with the copy read and no report of a machine in it, "reading spend" stood there for good; it names the machine.
const unreported = (st) => ({ value: "–", sub: `no spend reported yet by ${machineNames(st.unreported)}`, tone: "wait" });
/** A tile that comes to nothing while a machine's usage was not read says it is being read, or which machine has not reported. */
const known = (st, tile) => (st.usageMissing && tile.tone !== "bad" && !isMoney(tile) ? (st.unreported?.length ? unreported(st) : WAIT) : tile);

// Task P32.SS1.SH2.T41: all the Spend page shows of its two reads (the panel's `S`, the history's `H`). The other pages
// that show this money draw after each read, as before.
const PANEL = ["panel", "err", "logs", "errTokens", "logsWeek", "logsMonth", "outside", "outsideWeek", "outsideMonth", "outsidePending", "failed", "unread", "kept", "keptAt", "awaited", "usageMissing", "unreported", "fleets"];
const pageNews = () => liveNews(Boolean(S.at), PANEL.map((k) => S[k] ?? null), Boolean(H.at), H.hist, H.err ?? null, H.missing ?? null, H.fleets ?? null, selectedFleet());
const readDraw = (cx) => (view().kind === "spend" ? drawRead(S, cx, pageNews()) : cx.notify());
/** The view's own read came back: the money is read again when it is due, and drawn where it changed. */
export function spendRead(cx) {
  ensureSpend(cx);
  ensureHistory(cx);
  readDraw(cx);
}

function refresh(cx, S) {
  const sel = wantOf(S);
  runRefresh(S, cx, async (cx) => {
    S.rev = liveJoined() ? liveSpendRev() : null;
    // One `fleetctl [--fleet <f>] spend panel --json` for each fleet the selector names, added together.
    const choices = await loadFleetChoices();
    let names = targetFleets(sel, choices);
    // P10.SS1.SH1.T9 (bug B7): every fleet the totals leave out is named under them (unreadNote), so one machine's
    // money never passes for the whole fleet's: one the selector does not choose ("This fleet" on the PC) and one
    // "All fleets" could not reach. The PC said ~$16K since Sep 2023 for itself while the Mac said ~$29K for both.
    S.unread = notCounted(choices, names);
    // With the store away, one that cannot be reached is counted by its last report (task P30.SS2.SH3.T5).
    const held = sel === ALL ? withKept(names, S.unread) : { names, unread: S.unread, kept: [], keptAt: null };
    ({ names } = held);
    Object.assign(S, { unread: held.unread, kept: held.kept, keptAt: held.keptAt });
    const ask = panelsToAsk(names);
    const got = await Promise.all(names.map(async (fleet) => {
      if (!ask(fleet)) return { fleet, ok: false, json: null, err: FAILED.by.get(fleet).err };
      if (!liveJoined()) started();
      const r = liveJoined() ? liveSpendRead(fleet, "panel") : await hp(["spend", "panel"], isLocalFleet(fleet) ? { json: true } : { fleet, json: true }, 60000);
      const g = { fleet, ok: Boolean(r.ok && r.json), json: r.json ?? null, err: r.ok ? "" : r.err || "no answer", missing: Boolean(r.missing) };
      panelSaid(g);
      return g;
    }));
    S.loading = 0;
    S.at = Date.now();
    if (sel !== wantOf(S)) { S.at = 0; cx.notify(); return; }
    S.sel = sel;
    S.fleets = names; // the fleets this read covered (P8.SS1.SH1.T48: the Since tile checks its history read the same)
    const ok = got.filter((g) => g.ok);
    // P8.SS1.SH1.T42: a fleet whose fleetctl predates the panel's week (the Mac until it is upgraded) is asked
    // for the week with `fleetctl spend --since --until`, the command the week total equals.
    // (Not with a store joined: the panel in the store is the current fleetctl's, which carries both.)
    await Promise.all(ok.filter((g) => !liveJoined() && !g.json.week && g.json.day).map(async (g) => {
      const since = utcWeekStart(g.json.day), until = g.json.day;
      const r = await hp(["spend"], isLocalFleet(g.fleet) ? { since, until, json: true } : { fleet: g.fleet, since, until, json: true }, 60000);
      if (r.ok && r.json?.total) g.json = { ...g.json, week: { since, until, total: r.json.total } };
    }));
    // P8.SS1.SH1.T47: the same for this month.
    await Promise.all(ok.filter((g) => !liveJoined() && !g.json.month && g.json.day).map(async (g) => {
      const since = utcMonthStart(g.json.day), until = g.json.day;
      const r = await hp(["spend"], isLocalFleet(g.fleet) ? { since, until, json: true } : { fleet: g.fleet, since, until, json: true }, 60000);
      if (r.ok && r.json?.total) g.json = { ...g.json, month: { since, until, total: r.json.total } };
    }));
    const bad = got.filter((g) => !g.ok);
    S.usageMissing = usageUnread(names, ok, S.outsideRaw);
    S.unreported = liveUsable() ? names.filter(usageMissing) : [];
    S.outsidePending = !liveJoined() && ok.length > 0 && !S.outsideRaw;
    S.panel = ok.length ? mergeSpendPanels(ok.map((g) => g.json)) : null;
    // Task P10.SS1.SH1.T93: each fleet by the name every machine gives it, in the one order.
    // A report not here yet is no failed read; the session logs still stand in for it below, as for one that failed.
    const failed = bad.filter((g) => !g.missing);
    S.awaited = bad.filter((g) => g.missing).map((g) => g.fleet);
    if (ok.length) S.unread = [...new Set([...S.unread, ...S.awaited])];
    S.err = failed.length ? spendErrors(failed) : null;
    S.failed = [...failed].sort((a, b) => fleetOrder(a.fleet, b.fleet)).map((g) => fleetLabel(g.fleet));
    // A fleet whose StarFleet Command cannot be read still has session logs: read them for the number.
    // The read covers the week (P8.SS1.SH1.T42): today's estimate and this week's come from the same answer.
    // P8.SS1.SH1.T47: and the month. This estimate stands in for the panel, so it is read as often as the panel is.
    const day = localDay(), wk = localWeekStart(), mo = localMonthStart();
    const logs = await Promise.all(bad.map((g) => usageOf(g.fleet, 5000)));
    S.logs = bad.length ? logSpend(logs.filter(Boolean), day) : null;
    // Task P20.SS2.SH1.T2: with StarFleet Command unread, Tokens by Task still shows (the records, no OmniRoute side).
    S.errTokens = bad.length ? { tokens_by_task: logs.filter(Boolean).flatMap((l) => l.tokens_by_task ?? []).sort((a, b) => b.total - a.total), token_drift_percent: logs.find((l) => l?.token_drift_percent)?.token_drift_percent } : null;
    S.logsWeek = bad.length ? logSpend(logs.filter(Boolean), day, wk) : null;
    S.logsMonth = bad.length ? logSpend(logs.filter(Boolean), day, mo) : null;
    // P10.SS1.SH1.T7 (bug B6): and the fleets whose panel was read, for what bypassed their gateway; without it
    // the Dashboard said $0 today, this week and this month while the logs held ~$788 of Claude Code that day.
    // At most OUTSIDE_EVERY ms old: read every 30 s it took the Dashboard over its fleetctl starts a minute (plan task 157).
    // From the copy the read costs nothing, and one made before a machine's usage was in stood for five minutes as "$0".
    S.outsideRaw = await outsideReports(ok.map((g) => g.fleet));
    S.outsidePending = false;
    const agentsOf = new Map(ok.map((g) => [g.fleet, g.json.agents]));
    const outs = (S.outsideRaw ?? []).filter(Boolean).map((x) => outsideUsage(x.usage, agentsOf.get(x.fleet), day)).filter(Boolean);
    S.usageMissing = usageUnread(names, ok, S.outsideRaw);
    S.outside = outs.length ? logSpend(outs, day) : null;
    S.outsideWeek = outs.length ? logSpend(outs, day, wk) : null;
    S.outsideMonth = outs.length ? logSpend(outs, day, mo) : null;
    readDraw(cx);
  });
}

function bars(t, groups) {
  const hi = Math.max(1e-9, ...groups.map((g) => g.cost_usd));
  return v_flex().gap(T.sp.sm).px(T.pad.card).pb(T.pad.card)
    .children(groups.map((g, i) => h_flex().id(`mp-sp-b${i}`).gap(T.sp.md).items_center()
      .tooltip(`${g.id}: ${usd(g.cost_usd)} · ${g.requests} request${g.requests === 1 ? "" : "s"} · ${fmtTok(g.input)} in, ${fmtTok(g.output)} out`)
      .child(div().flex_none().w(120).whitespace_normal().text_size(T.text.sm).text_color(g.attributed ? t.foreground : t.dim).child(g.id))
      .child(div().flex_1().min_w(0).h(8).rounded(2).bg(t.raised)
        .child(div().h_full().rounded(2).bg(INFO).w(`${Math.max(g.cost_usd > 0 ? 2 : 0, Math.round((100 * g.cost_usd) / hi))}%`)))
      .child(div().flex_none().w(64).text_right().text_size(T.text.xs).text_color(t.muted).child(usd(g.cost_usd)))));
}

function shieldCard(t, ships) {
  return card(t, "mp-sp-shields").child(cardHeader(t, "Shields"))
    .child(div().px(T.pad.card).pb(T.sp.md).whitespace_normal().text_size(T.text.xs).text_color(t.dim).child("Hosted spend against each Ship's limit"))
    .child(ships.length === 0 ? empty(t, someMissing(S) ?"Whether a Ship has launched is not known: not every spend read worked." : "No Ship has launched yet.")
      : v_flex().gap(T.sp.md).px(T.pad.card).pb(T.pad.card).children(ships.map((s, i) => {
        const pct = shieldPct(s);
        return h_flex().id(`mp-sp-s${i}`).gap(T.sp.md).items_center()
          .tooltip(s.shield_usd == null ? `${s.ship}: no shield set` : `${s.ship}: ${usd(s.spent_usd)} of ${usd(s.shield_usd)}`)
          .child(ring(`sp-${s.ship}-${pct}`, pct, shieldColor(pct), t.raised, 28, 4))
          .child(v_flex().flex_1().min_w(0)
            .child(div().whitespace_normal().text_size(T.text.sm).child(s.ship))
            .child(div().text_size(T.text.xs).text_color(t.dim).child(s.shield_usd == null ? "no shield" : `${usd(s.spent_usd)} of ${usd(s.shield_usd)}`)))
          .child(div().flex_none().text_size(T.text.xs).text_color(t.muted).child(s.shield_usd == null ? "" : `${usd(s.remaining_usd)} left`));
      })));
}

/**
 * The heading of the gateway's own card: [title, null, sub]. One figure for today (task P30.SS2.SH3.T1): "Spend today" only
 * while its number is the one the strip, the Dashboard and the bottom line say; with session logs on top it says it is a part.
 */
export const totalHead = (p, st) => {
  const all = spendTile(st).value, own = p.total.requests > 0 ? usd(p.total.cost_usd) : "$0";
  return all === own ? ["Spend today", null, `${p.day} UTC · through StarFleet Command`]
    : ["Through StarFleet Command today", null, `${p.day} UTC · part of "Spent today" above`];
};
// A source's estimate: "$0" when nothing was used, "not priced" when its tokens have no list price (Codex read
// "~$0.0000" in his window, P8.SS1.SH1.T48).
export const usageCost = (a) => (a.log_cost_usd >= 0.005 ? `~${usd(a.log_cost_usd)}` : a.log_tokens ? "not priced" : "$0");
// Task P20.SS2.SH1.T2: "Tokens by Task" replaces the Claude Code and Codex log usage block. One row per Task with
// `usage.tokens` records today, whatever the program (Claude Code, Codex, Pi, ACP and the rest), beside what OmniRoute
// spent on the same Task, flagged where the two counts disagree by more than `token_drift_percent`.
const PROGRAMS = { "claude-code": "Claude Code", codex: "Codex", pi: "Pi", gemini: "Gemini", antigravity: "Antigravity", acp: "ACP" };
export const programName = (cls) => PROGRAMS[cls] ?? (String(cls).startsWith("acp") ? "ACP" : String(cls));
// The row's flag text: empty when the counts agree or OmniRoute routed nothing for the Task.
export const driftNote = (r) =>
  r?.drift?.flagged ? `differs from OmniRoute by ${r.drift.percent}% (${fmtTok(r.drift.comparable)} here, ${fmtTok(r.drift.omniTokens)} there)` : "";
export const tokenRows = (panel) => (Array.isArray(panel?.tokens_by_task) ? panel.tokens_by_task : []);
function tokensCard(t, panel) {
  const rows = tokenRows(panel);
  const row = (r) => {
    const flag = driftNote(r);
    return v_flex().id(`mp-sp-tk-${r.task}`).gap(T.sp.xs)
      .child(h_flex().gap(T.sp.md).items_center()
        .child(div().flex_1().min_w(0).whitespace_normal().text_size(T.text.sm).font_medium().child(r.task))
        .child(div().flex_none().text_size(T.text.xs).text_color(t.dim).child(r.classes.map(programName).join(", ")))
        .child(div().flex_none().text_size(T.text.sm).tooltip(`Input ${r.input}, output ${r.output}, cache read ${r.cached}, cache write ${r.cacheWrite}, in ${r.turns} turn${r.turns === 1 ? "" : "s"}`).child(`${fmtTok(r.total)} tokens`))
        .child(div().flex_none().w(72).text_right().text_size(T.text.xs).text_color(t.muted).child(r.omni_cost_usd == null ? "not routed" : usd(r.omni_cost_usd))))
      .when(Boolean(flag), (e) => e.child(div().id(`mp-sp-tk-flag-${r.task}`).pl(16).text_size(T.text.xs).text_color(WARN).child(`⚠ ${flag}`)));
  };
  // The line under the heading wraps: cut to one line, the percent was lost (task P30.SS2.SH1.T14).
  return card(t, "mp-sp-tokens").child(cardHeader(t, "Tokens by Task"))
    .child(div().px(T.pad.card).pb(T.sp.md).whitespace_normal().text_size(T.text.xs).text_color(t.dim).child(`Each program's own usage, today, beside OmniRoute dollars · flag above ${panel?.token_drift_percent ?? 10}%`))
    .child(rows.length === 0 ? empty(t, someMissing(S) ?"Whether there are token records today is not known: not every spend read worked." : "No token records today.")
      : v_flex().gap(T.sp.lg).px(T.pad.card).pb(T.pad.card).children(rows.map(row)));
}

// A read in flight, as the time it started. A reload of the mod strands the read's task (it never settles), and
// the state lives on globalThis across the reload, so a flag that only the task clears stayed set and the spend was
// never read again (P10.SS1.SH1.T7, bug B6: still $0 after the fix was installed). A read older than READ_STALE ms
// counts as gone.
export const READ_STALE = 180000;
export const OUTSIDE_EVERY = 5 * 60000;
/**
 * Task P30.SS2.SH4.T6: one `usage` report of each machine for all that is made of it: the Dashboard's tokens per day, the estimate
 * of what went round the gateway, and the estimate in place of a panel that failed. Each read its own, and with failing panels the
 * Dashboard started 13 programs a minute. The whole report has every day the shorter one (`--since`) had; logSpend picks the days.
 */
const USE = (globalThis.__fvUsageKept ??= { by: new Map(), rev: 0 });
export const usageRev = () => USE.rev;
// The programs started for the money in the last minute. The rest of the Dashboard starts 5 a minute at most, and the whole is to
// stay at 10: with 5 started here, a report that is not too old waits for the next refresh.
const STARTS = (globalThis.__fvMoneyStarts ??= []);
const MONEY_STARTS = 5;
const started = () => { STARTS.push(Date.now()); };
const mayStart = () => {
  const now = Date.now(), late = STARTS.filter((at) => at <= now && now - at < 60000); // a clock set back leaves none in the future
  STARTS.splice(0, STARTS.length, ...late);
  return late.length < MONEY_STARTS;
};
/** A machine's usage report, at most `keep` ms old, or null when it could not be read. One read at a time for each machine. */
export async function usageOf(fleet, keep) {
  if (liveJoined()) { const r = liveSpendRead(fleet, "usage"); return r.ok && r.json ? r.json : null; }
  const k = USE.by.get(fleet) ?? { at: 0, json: null, tried: 0, run: null };
  USE.by.set(fleet, k);
  if (k.at > Date.now()) k.at = 0;
  if (k.json && Date.now() - k.at <= keep) return k.json;
  if (k.run && Date.now() - k.tried < READ_STALE) return k.run;
  if (k.json && Date.now() - k.at <= OUTSIDE_EVERY && !mayStart()) return k.json;
  started();
  k.tried = Date.now();
  k.run = (async () => {
    try {
      const r = await hp(["usage"], isLocalFleet(fleet) ? { json: true } : { fleet, json: true }, 120000);
      if (!r.ok || !r.json) return null;
      k.json = r.json; k.at = Date.now(); USE.rev++;
      return k.json;
    } finally { k.run = null; }
  })();
  return k.run;
}
const EARLY = 60000; // a report is renewed this long before it is too old, one machine at each refresh, so their reads do not fall together
/** The reports for the estimate outside the gateway, of the machines whose panel was read: none older than OUTSIDE_EVERY. */
async function outsideReports(fleets) {
  const age = (f) => Date.now() - (USE.by.get(f)?.at ?? 0), tried = (f) => Date.now() - (USE.by.get(f)?.tried ?? 0);
  const next = [...fleets].sort((a, b) => age(b) - age(a)).find((f) => age(f) > OUTSIDE_EVERY - EARLY);
  return await Promise.all(fleets.map(async (fleet) => {
    // One that just failed is not asked again at every refresh.
    if (!liveJoined() && age(fleet) > OUTSIDE_EVERY && !USE.by.get(fleet)?.run && tried(fleet) < EARLY) return null;
    const usage = await usageOf(fleet, OUTSIDE_EVERY - (fleet === next ? EARLY : 0));
    return usage ? { fleet, usage } : null;
  }));
}
/**
 * The panels that failed, and when the next one of them is asked. The estimate of the session logs stands in for such a machine and
 * is read at every refresh; its panel was asked again beside it each time. One of them is asked a minute, the longest ago first, and
 * all at once when one answers.
 */
const FAILED = (globalThis.__fvPanelsFailed ??= { by: new Map(), next: 0 });
const ASK_AGAIN = 55000;
const forgetFailed = () => { FAILED.by.clear(); FAILED.next = 0; };
/** Forget every report and failed panel kept (tests: one window's state in many). */
export const forgetKeptMoney = () => { USE.by.clear(); USE.rev++; STARTS.length = 0; forgetFailed(); };
function panelsToAsk(names) {
  if (liveJoined()) return () => true;
  const down = names.filter((f) => FAILED.by.has(f)).sort((a, b) => FAILED.by.get(a).at - FAILED.by.get(b).at);
  const again = down.length && (Date.now() >= FAILED.next || FAILED.next - Date.now() > ASK_AGAIN) ? down[0] : null;
  if (again) FAILED.next = Date.now() + ASK_AGAIN;
  return (f) => !FAILED.by.has(f) || f === again;
}
function panelSaid({ fleet, ok, err }) {
  if (liveJoined()) return;
  if (!ok) { FAILED.by.set(fleet, { at: Date.now(), err }); FAILED.next = Math.max(FAILED.next, Date.now() + ASK_AGAIN); }
  else if (FAILED.by.has(fleet)) forgetFailed();
}
export const readBusy = (st, now = Date.now()) => Boolean(st?.loading) && now - Number(st.loading) < READ_STALE;
// Reads the panel when it is older than 30 s or the fleet selector changed; the Spend page and the
// Dashboard's "Spend today" tile (P8.SS1.SH1.T39) share this one read and its answer.
// `whole`: the whole fleet's money, whatever the selector says (bug B19; every page but the Spend page).
export function ensureSpend(cx, whole = false) {
  if (!sharedRead()) return;
  const st = whole ? wholeSpend() : S;
  if (!readBusy(st) && (Date.now() - st.at > 30000 || st.sel !== wantOf(st) || (liveJoined() && st.rev !== liveSpendRev()))) refresh(cx, st);
}
// The Dashboard tile: the same number the Spend page shows. Through StarFleet Command when it can be read,
// else the session-log estimate, else why there is none. { value, sub, tone: "ok" | "dim" | "bad" | "wait" }.
// The gateway's dollars plus the session-log estimate of what went round it (P10.SS1.SH1.T7, bug B6), or null
// when the logs show nothing outside the gateway (the plain gateway number then stands).
// P10.SS1.SH1.T9 (bug B7): `failed` is the session-log estimate of the fleets whose StarFleet Command could not be
// read (the Mac's keychain): it was worked out and then left out whenever another fleet's panel was read. `unread`
// names the fleets that could not be reached at all, so the number says it is not the whole fleet.
export function withOutside(total, out, err, what = "", failed = null, unread = []) {
  const est = (Number(out?.costUsd) || 0) + (Number(failed?.costUsd) || 0);
  if (est < 0.005) return null;
  const n = total?.requests ?? 0, gw = Number(total?.cost_usd) || 0;
  return {
    value: `~${usd(gw + est)}`,
    sub: `~${usd(est)} from session logs${what}, outside StarFleet Command · ${n > 0 ? `${usd(gw)} in ` : ""}${n} request${n === 1 ? "" : "s"} through StarFleet Command${err && !(failed?.tokens > 0) ? " · some fleets not read" : ""}${unreadNote(unread)}`,
    tone: "ok",
  };
}
// The fleets of the selector that a read of `names` leaves out.
// Task P10.SS1.SH1.T104: this machine's own choice is "local", but a selection may name it as the others do
// ("prince-desktop" chosen on the PC itself, as `screen check --choices prince-desktop` does): it is read then,
// and was listed as not counted ("Mac, PC, ROG, ... not counted" on the PC where the Mac said "Mac, ROG, ...").
export const notCounted = (choices, names) => {
  const read = new Set((names ?? []).map(String));
  const counted = (c) => read.has(c.value) || Boolean(c.local && c.label && read.has(String(c.label)));
  return (choices ?? []).filter((c) => !c.all && !counted(c)).map((c) => c.value);
};
// " · Mac not counted" for each fleet the totals could not reach; "" when every fleet was read.
export const unreadNote = (unread) => ((unread ?? []).length ? ` · ${unread.map((f) => machineShort(f)).join(", ")} not counted` : "");
/**
 * With the store away a machine that cannot be heard is counted by what it last reported (lib.js lastKnown), not left out
 * as "not counted": { names, unread, kept, keptAt } from the fleets to be read and those left out.
 */
export function withKept(names, unread, last = lastKnown) {
  const held = (unread ?? []).map((fleet) => ({ fleet, was: last(fleet) })).filter((x) => x.was?.spend?.panel);
  const kept = held.map((x) => x.fleet);
  const times = held.map((x) => x.was.spendAt).filter(Boolean);
  return { names: [...names, ...kept], unread: (unread ?? []).filter((f) => !kept.includes(f)), kept, keptAt: times.length ? Math.min(...times) : null };
}
/** A figure with a machine's last report in it says of when that is. */
const dated = (st, tile) => (st.kept?.length ? { ...tile, sub: `${tile.sub} · ${st.kept.map((f) => machineShort(f)).join(", ")} ${st.keptAt ? asOfText(st.keptAt) : "as of earlier"}` } : tile);
/** A tile of spend that was not all read says no nought (the rule of mailbox.js). */
const sure = (st, tile) => (someMissing(st) && tile.value === "$0" ? { ...tile, value: "—" } : tile);
/** Whether a machine's spend is missing from the totals: its read failed, or its report is not here yet. */
const someMissing = (st) => Boolean(st.err || st.awaited?.length);
// A report not here yet is no failed read ("Spend could not be read" stood there before anything was read, on the ROG,
// task P30.SS2.SH3.T5): it is being read, and once the copy is read the machine is named.
const notYet = (st) => (st.awaited?.length && liveUsable() ? { value: "–", sub: `no spend reported yet by ${machineNames(st.awaited)}`, tone: "wait" } : WAIT);
export const spendTile = (st = S) => dated(st, sure(st, known(st, unfinished(st, tileOf(st)))));
// The first panel is drawn before the session logs are in: its figure is not the whole yet ($2.00, then ~$2.24).
const unfinished = (st, tile) => (st.outsidePending && tile.tone !== "bad" ? { ...tile, sub: `${tile.sub} · session logs still being read` } : tile);
export const spendWeek = (st = S) => dated(st, sure(st, known(st, weekOf(st))));
export const spendMonth = (st = S) => dated(st, sure(st, known(st, monthOf(st))));
function tileOf(st) {
  const p = st.panel, L = st.logs;
  if (p) {
    const n = p.total?.requests ?? 0;
    const both = withOutside(p.total, st.outside, st.err, "", L, st.unread);
    if (both) return both;
    return {
      value: n > 0 ? usd(p.total.cost_usd) : "$0",
      sub: `${n} request${n === 1 ? "" : "s"} · through StarFleet Command${st.err ? " · some fleets not read" : ""}${unreadNote(st.unread)}`,
      tone: n > 0 ? "ok" : "dim",
    };
  }
  if (st.err && L) {
    const text = logSpendText(L);
    return { value: text.startsWith("~") ? text : "—", sub: (text.startsWith("~") ? "estimate from session logs" : spendErrorTitle(st.err)) + unreadNote(st.unread), tone: "dim" };
  }
  if (st.err) return { value: "—", sub: spendErrorTitle(st.err), tone: "bad" };
  return notYet(st);
}

// This week's money (P8.SS1.SH1.T42): the last 7 days to today from the same read. The panel's week total
// (fleetctl spend panel's `week`) when StarFleet Command was read, else the session-log estimate for the week.
function weekOf(st) {
  const p = st.panel, W = st.logsWeek;
  if (p?.week) {
    const both = withOutside(p.week.total, st.outsideWeek, st.err, ", last 7 days", W, st.unread);
    if (both) return both;
    const n = p.week.total?.requests ?? 0;
    return { value: n > 0 ? usd(p.week.total.cost_usd) : "$0", sub: `${utcSpan(p.week.since, p.week.until)} · ${n} request${n === 1 ? "" : "s"}${st.err ? " · some fleets not read" : ""}`, tone: n > 0 ? "ok" : "dim" };
  }
  if (W && (st.err || p)) {
    const text = logSpendText(W);
    return { value: text.startsWith("~") ? text : "—", sub: text.startsWith("~") ? "estimate from session logs, last 7 days" : st.err ? spendErrorTitle(st.err) : "No usage in the logs this week", tone: "dim" };
  }
  if (p) return { value: "—", sub: "this week not read: that fleet's fleetctl has no week total yet", tone: "dim" };
  if (st.err) return { value: "—", sub: spendErrorTitle(st.err), tone: "bad" };
  return notYet(st);
}
// This month's money (P8.SS1.SH1.T47): the calendar month to today, the same way as the week. The panel's month
// total when StarFleet Command was read, else the session-log estimate for the month.
function monthOf(st) {
  const p = st.panel, M = st.logsMonth;
  if (p?.month) {
    const both = withOutside(p.month.total, st.outsideMonth, st.err, ", this month", M, st.unread);
    if (both) return both;
    const n = p.month.total?.requests ?? 0;
    return { value: n > 0 ? usd(p.month.total.cost_usd) : "$0", sub: `${utcSpan(p.month.since, p.month.until)} · ${n} request${n === 1 ? "" : "s"}${st.err ? " · some fleets not read" : ""}`, tone: n > 0 ? "ok" : "dim" };
  }
  if (M && (st.err || p)) {
    const text = logSpendText(M);
    return { value: text.startsWith("~") ? text : "—", sub: text.startsWith("~") ? "estimate from session logs, this month" : st.err ? spendErrorTitle(st.err) : "No usage in the logs this month", tone: "dim" };
  }
  if (p) return { value: "—", sub: "this month not read: that fleet's fleetctl has no month total yet", tone: "dim" };
  if (st.err) return { value: "—", sub: spendErrorTitle(st.err), tone: "bad" };
  return notYet(st);
}

// Several fleets' histories in one: totals added, the earliest start, every source kept and named by its fleet.
export function mergeHistories(got) {
  const list = (got ?? []).filter((g) => g?.json?.total);
  if (!list.length) return null;
  const many = list.length > 1;
  const since = list.map((g) => g.json.since).filter(Boolean).sort()[0] ?? null;
  return {
    since,
    until: list.map((g) => g.json.until).filter(Boolean).sort().pop() ?? null,
    total: {
      tokens: list.reduce((n, g) => n + (g.json.total.tokens ?? 0), 0),
      cost_usd: list.reduce((n, g) => n + (g.json.total.cost_usd ?? 0), 0),
    },
    // Task P10.SS1.SH1.T93: each machine named as every machine names it ("this machine" read differently on each).
    sources: [...list].sort((a, b) => fleetOrder(a.fleet, b.fleet)).flatMap((g) => (g.json.sources ?? []).map((s) => (many ? { ...s, label: `${s.label} (${fleetLabel(g.fleet)})` } : s))),
    palace_read_at: list.map((g) => g.json.palace_read_at).filter(Boolean).sort()[0] ?? null,
    // One note that several machines give is said once, with their names (task P30.SS2.SH1.T14: it stood twice in a row).
    notes: [...new Set(list.map((g) => g.json.palace_note).filter(Boolean))].map((note) => (many ? `${note} (${list.filter((g) => g.json.palace_note === note).map((g) => fleetLabel(g.fleet)).join(", ")})` : note)),
  };
}
function refreshHistory(cx, H) {
  H.rev = liveJoined() ? liveSpendRev() : null; // the copy's spend values this read saw (task P30.SS1.SH1.T13)
  const sel = wantOf(H);
  runRefresh(H, cx, async (cx) => {
    const names = targetFleets(sel, await loadFleetChoices());
    // Reading MemPalace the first time (or after a week) takes a while; after that fleetctl answers from its keep.
    const got = await Promise.all(names.map(async (fleet) => {
      const r = liveJoined() ? liveSpendRead(fleet, "history") : await hp(["spend"], isLocalFleet(fleet) ? { period: "history", json: true } : { fleet, period: "history", json: true }, 300000);
      return { fleet, json: r.ok ? r.json : null, err: r.ok ? "" : r.err || "no answer" };
    }));
    H.loading = 0;
    H.at = Date.now();
    if (sel !== wantOf(H)) { H.at = 0; cx.notify(); return; }
    H.sel = sel;
    H.fleets = names;
    H.hist = mergeHistories(got);
    const bad = got.filter((g) => !g.json);
    H.missing = bad.map((g) => g.fleet);
    H.err = bad.length ? spendErrors(bad) : null;
    readDraw(cx);
  });
}
export function ensureHistory(cx, whole = false) {
  if (!sharedRead()) return;
  const h = whole ? wholeHistory() : H, st = whole ? wholeSpend() : S;
  // Read again at once when the month counted a fleet this history did not read (P8.SS1.SH1.T48).
  const behind = h.fleets && st.fleets && st.sel === h.sel && st.fleets.some((f) => !h.fleets.includes(f));
  // Task P30.SS1.SH1.T13 (review 1): with the copy in use, read again when its spend values changed: a read made before
  // the machines' history was in said "history not read" for ten minutes.
  const moved = liveJoined() && liveUsable() && h.rev !== liveSpendRev();
  if (!readBusy(h) && (moved || Date.now() - h.at > HISTORY_TTL || h.sel !== wantOf(h) || (behind && Date.now() - h.at > 30000))) refreshHistory(cx, h);
}
// Since the first record (P8.SS1.SH1.T47): always an estimate, and it says from when, so it never passes for an
// all-time figure. { label, value, sub, tone }.
// The fleets the month counted that the history did not (P8.SS1.SH1.T48: a fleet left out of the history read,
// with no error, made the part-total look whole), plus those whose history failed.
function historyMissing(h, st) {
  const got = new Set(h.fleets ?? []);
  const left = h.fleets && st?.fleets ? st.fleets.filter((f) => !got.has(f)) : [];
  return [...new Set([...(h.missing ?? []), ...left])];
}
export function spendSince(h = H, st = S) {
  const x = h.hist;
  const missing = historyMissing(h, st);
  // A fleet that gave no history (its fleetctl predates it): no part-total, which would read below this month's
  // all-fleet number; the fleets that did answer are named in the line under it (the week's rule, fleetsel.js).
  if (x?.since && (h.err || missing.length)) {
    const who = [...missing].sort((a, b) => fleetOrder(a, b)).map((f) => fleetLabel(f)).join(", ") || "a fleet";
    return { label: `Since ${fmtDay(x.since)}`, value: "—", sub: `${who}: no history yet (older fleetctl) · the rest ~${usd(x.total.cost_usd)}`, tone: "dim" };
  }
  if (x?.since) {
    const n = x.sources?.filter((s) => s.counted).length ?? 0;
    return { label: `Since ${fmtDay(x.since)}`, value: `~${usd(x.total.cost_usd)}`, sub: `estimate · ${n} source${n === 1 ? "" : "s"}${unreadNote(st.unread)}`, tone: "ok" };
  }
  if (x) return { label: "Since the first record", value: "—", sub: "no usage recorded", tone: "dim" };
  if (h.err) return { label: "Since the first record", value: "—", sub: missing.length ? `no history reported yet by ${missing.map((f) => machineShort(f)).join(", ")}` : "history not read", tone: "dim" };
  return { label: "Since the first record", value: "…", sub: "reading history", tone: "wait" };
}
// "23 DEC 2026": the start of the long-range total in the status line, with the day as the "Since" tile says it
// (task P30.SS2.SH1.T14).
const sinceShort = (d) => fmtDay(d).toUpperCase();
// One line for a narrow bar (the LCARS frame's status line, seen from every space, the First Mate's HQ included).
// The whole fleet's money, whatever the selector says (bug B19).
export function moneyLine(st = wholeSpend(), h = wholeHistory()) {
  const d = spendTile(st), w = spendWeek(st), m = spendMonth(st), x = spendSince(h, st);
  return `${d.value} TODAY · ${w.value} THIS WEEK · ${m.value} THIS MONTH`
    + (h.hist?.since && !h.err && !historyMissing(h, st).length ? ` · ${x.value} SINCE ${sinceShort(h.hist.since)}` : "")
    + unreadNote(st.unread).toUpperCase();
}
// Money spent in dollars, large and plain: today and this week, the Spend page's read (P8.SS1.SH1.T42). Shown on
// the Dashboard, every spacedock's Overview and the All machines page; a click opens the Spend page.
// `whole` (the default): the whole fleet's money, whatever the selector says (bug B19). The Spend page passes
// false: it has the selector on it, and its strip follows the choice made there.
export function moneyStrip(t, id, cx, { whole = true, later = false } = {}) {
  // `later` (task P26.SS4.SH1.T1): the Dashboard, with the live store, starts these reads itself a few seconds after the
  // draw (dashboard.js slowTiles), so the click that opened it starts no program on another machine.
  if (!later) {
    ensureSpend(cx, whole);
    ensureHistory(cx, whole);
  }
  const st = whole ? wholeSpend() : S, h = whole ? wholeHistory() : H;
  const since = spendSince(h, st);
  // A tile is never narrower than an amount needs: in a narrow window the four go to two rows. Squeezed to a
  // quarter of the width each, "$2.00" broke after "$2.0" (task P30.SS2.SH1.T14).
  const cell = (cid, label, x) => v_flex().id(cid).flex_1().min_w(200).px(T.pad.card).py(T.sp.lg).gap(T.sp.xs)
    .child(div().text_size(T.text.sm).font_medium().text_color(t.muted).child(label))
    .child(div().text_size(T.text.display).line_height(`${T.lh.display}px`).font_semibold()
      .text_color(x.tone === "bad" ? BAD : x.tone === "ok" ? t.foreground : t.dim).child(x.value))
    .child(div().text_size(T.text.xs).text_color(t.dim).whitespace_normal().child(x.sub));
  return h_flex().id(id).w_full().flex_wrap().items_stretch().rounded(T.r.panel).bg(t.surface).border_1().border_color(t.border).overflow_hidden()
    .cursor_pointer().hover((s) => s.bg(t.hover)).tooltip("Open the Spend page")
    .on_click(() => { setShared("mp.view", { kind: "spend" }); showCenter("mp-view"); })
    .child(cell(`${id}-today`, "Spent today", spendTile(st)))
    .child(cell(`${id}-week`, "Spent this week", spendWeek(st)).border_l_1().border_color(t.border))
    .child(cell(`${id}-month`, "Spent this month", spendMonth(st)).border_l_1().border_color(t.border))
    .child(cell(`${id}-since`, since.label, since).border_l_1().border_color(t.border));
}

// The Spend page's history card (P8.SS1.SH1.T47): each source with the days it covers, how it was counted and
// priced, and its estimate. A source listed but not counted (already in another) says so.
const METHOD = { "session-logs": "session-log tokens", "log-tokens": "log tokens", "text-estimate": "text length", local: "local, $0", free: "free model, $0", duplicate: "not counted" };
export const sourceDays = (s) => (s.since ? (s.since === s.until ? fmtDay(s.since) : `${fmtDay(s.since)} – ${fmtDay(s.until)}`) : "undated");
// Every text of a source's row is whole: a long one wraps and the row grows (task P30.SS2.SH3.T3).
export function historyRow(t, r, i) {
  return h_flex().id(`mp-sp-h${i}`).gap(T.sp.md).items_center()
    .tooltip(`${r.label}: ${r.how}. ${r.priced}.`)
    .child(div().flex_none().w(220).whitespace_normal().text_size(T.text.sm).text_color(r.counted ? t.foreground : t.dim).child(r.label))
    .child(div().flex_1().min_w(0).whitespace_normal().text_size(T.text.xs).text_color(t.dim).child(sourceDays(r)))
    .child(div().flex_none().w(140).whitespace_normal().text_size(T.text.xs).text_color(t.muted).child(METHOD[r.method] ?? r.method))
    .child(div().flex_none().w(72).text_right().text_size(T.text.sm).text_color(r.counted ? t.foreground : t.dim).child(!r.counted ? "—" : r.cost_usd > 0 ? `~${usd(r.cost_usd)}` : "$0"));
}
function historyCard(t) {
  const x = H.hist, s = spendSince();
  const head = cardHeader(t, s.label, null, x?.since ? `${s.value} · estimate at API list price, not what was paid` : s.sub);
  if (!x) return card(t, "mp-sp-hist").child(head).child(H.err ? empty(t, H.err) : skeleton(t, 3));
  const rows = [...(x.sources ?? [])].sort((a, b) => Number(b.counted) - Number(a.counted) || b.cost_usd - a.cost_usd);
  return card(t, "mp-sp-hist").child(head)
    .child(v_flex().gap(T.sp.sm).px(T.pad.card).pb(T.pad.card)
      .children(rows.map((r, i) => historyRow(t, r, i)))
      .child(div().pt(T.sp.xs).text_size(T.text.xs).text_color(t.dim)
        .child("Text-only chats: characters ÷ 4 for tokens, the person's lines as input and the replies as output, at the service's model list price; context sent again each turn is not in the text, so these are floors. Subscriptions bill a flat fee, not per token. Hover a row for its method."))
      .when(Boolean(x.notes?.length), (e) => e.child(div().text_size(T.text.xs).text_color(t.dim).child(`MemPalace: ${x.notes.join("; ")}`))));
}

export function spendView(ws, t, cx) {
  ensureSpend(cx);
  drawn(S, pageNews());
  const p = S.panel;
  const bar = fleetBar(t, cx, "mp-sp-fleet");
  if (!p) {
    const L = S.logs;
    return v_flex().gap(12).child(bar)
      .child(moneyStrip(t, "mp-sp-money", cx, { whole: false }))
      .child(S.err ? spendBanner(t, S.err) : S.awaited?.length && liveUsable() ? card(t, "mp-sp-awaited").child(empty(t, `No spend reported yet by ${machineNames(S.awaited)}.`)) : skeleton(t, 6))
      // Logs no machine has reported are not "No usage in the logs today" (task P30.SS2.SH4.T6).
      .when(Boolean(someMissing(S) && L) &&(L.tokens > 0 || !S.unreported?.length), (e) => e.child(logCard(t, L)).child(tokensCard(t, S.errTokens ?? {})))
      .child(historyCard(t));
  }
  const chip = (k, label) => h_flex().id(`mp-sp-f-${k}`).h(22).px(T.sp.md).rounded(T.r.chip).items_center().cursor_pointer().text_size(T.text.sm).font_medium()
    .bg(S.by === k ? t.surface : "#00000000").text_color(S.by === k ? t.foreground : t.muted)
    .on_click((_e, cx) => { S.by = k; cx.notify(); }).child(label);
  const groups = p.by[S.by] ?? [];
  return v_flex().gap(12)
    .child(bar)
    .child(moneyStrip(t, "mp-sp-money", cx, { whole: false }))
    .when(Boolean(S.err), (e) => e.child(spendBanner(t, S.err)))
    .child(card(t, "mp-sp-total").child(cardHeader(t, ...totalHead(p, S)))
      .child(h_flex().px(T.pad.card).pb(T.pad.card).gap(24).items_end()
        .child(p.total.requests > 0
          ? div().text_size(T.text.xl).font_semibold().child(spendTotalText(p))
          : div().text_size(T.text.xl).font_semibold().text_color(t.dim).child(someMissing(S) ? "—" : spendTotalText(p)))
        // No nought, and no "none", of spend that was not all read (the rule of mailbox.js).
        .child(div().text_size(T.text.sm).text_color(t.dim).child(someMissing(S) && !p.total.requests ?"What was spent today is not known" : requestsLine(p.total)))))
    .child(card(t, "mp-sp-by").child(cardHeader(t, "Spend by", h_flex().p(2).gap(2).rounded(T.r.ctrl).bg(t.raised).children(DIMS.map(([k, l]) => chip(k, l)))))
      .child(groups.length ? bars(t, groups) : empty(t, someMissing(S) ? "What was spent today is not known: not every spend read worked." : S.by === "workflow" ? "No workflow run spent anything today." : "No requests recorded today.")))
    .child(h_flex().gap(12).items_start()
      .child(v_flex().flex_1().min_w(0).child(shieldCard(t, p.ships)))
      .child(v_flex().flex_1().min_w(0).child(tokensCard(t, p))))
    .child(historyCard(t));
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./spendview.js";
import { registerMod } from "./modreg.js";
registerMod("spendview", SELF_MOD);
