// Spend and usage panel (view kind "spend", shared("mp.view") = { kind: "spend" }). The data is one call,
// `fleetctl spend panel --json` (src/spend-panel.ts): today's StarFleet Command spend, so the big number is
// the same total `fleetctl spend --period today --json` prints. Below it: bars of that spend by spacedock,
// Ship, rank and task (charts.js ring, the dash cards and chips), each Ship's shield as a ring, and Claude Code
// and Codex usage from the session logs, with the part that did not pass through StarFleet Command marked.
import { div } from "gpui-kit";
import { setShared } from "herdr";
import { h_flex, v_flex } from "gpui-base";
import { T } from "./tokens.js";
import { hp, isLocalFleet, showCenter, card, cardHeader, empty, OK, WARN, BAD, INFO, fmtTok } from "./lib.js";
import { ring } from "./charts.js";
import { skeleton } from "./ide.js";
import { selectedFleet, targetFleets, loadFleetChoices, mergeSpendPanels, fleetBar } from "./fleetsel.js";

const CLAUDE = "#c98a6c", CODEX = "#6aa58f";
const DIMS = [["spacedock", "Spacedock"], ["ship", "Ship"], ["rank", "Rank"], ["task", "Task"]];
const S = (globalThis.__fvSpend ??= { panel: null, err: null, at: 0, loading: false, by: "ship", sel: null, logs: null, logsWeek: null });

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
export const spendErrorTitle = (err) =>
  spendCase(err) === "unauthorised" ? "Not authorised to read usage"
  : spendCase(err) === "down" ? "StarFleet Command is down"
  : "Spend could not be read";
// The body of the banner: the error fleetctl printed, which carries what to run.
export const spendBannerText = (err) => String(err ?? "");
export const spendBanner = (t, err) =>
  card(t, "mp-sp-err")
    .child(cardHeader(t, spendErrorTitle(err), null, "Spend cannot be read"))
    .child(empty(t, spendBannerText(err)));
// The big number of the total card: dollars, or the plain word for an empty day.
export const spendTotalText = (panel) =>
  panel.total.requests > 0 ? usd(panel.total.cost_usd) : "No spend yet today";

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

function refresh(cx) {
  S.loading = true;
  const sel = selectedFleet();
  cx.spawn(async (cx) => {
    // One `fleetctl [--fleet <f>] spend panel --json` for each fleet the selector names, added together.
    const names = targetFleets(sel, await loadFleetChoices());
    const got = await Promise.all(names.map(async (fleet) => {
      const r = await hp(["spend", "panel"], isLocalFleet(fleet) ? { json: true } : { fleet, json: true }, 60000);
      return { fleet, ok: Boolean(r.ok && r.json), json: r.json ?? null, err: r.ok ? "" : r.err || "no answer" };
    }));
    S.loading = false;
    S.at = Date.now();
    if (sel !== selectedFleet()) { S.at = 0; cx.notify(); return; }
    S.sel = sel;
    const ok = got.filter((g) => g.ok);
    // P8.SS1.SH1.T42: a fleet whose fleetctl predates the panel's week (the Mac until it is upgraded) is asked
    // for the week with `fleetctl spend --since --until`, the command the week total equals.
    await Promise.all(ok.filter((g) => !g.json.week && g.json.day).map(async (g) => {
      const since = utcWeekStart(g.json.day), until = g.json.day;
      const r = await hp(["spend"], isLocalFleet(g.fleet) ? { since, until, json: true } : { fleet: g.fleet, since, until, json: true }, 60000);
      if (r.ok && r.json?.total) g.json = { ...g.json, week: { since, until, total: r.json.total } };
    }));
    const bad = got.filter((g) => !g.ok);
    S.panel = ok.length ? mergeSpendPanels(ok.map((g) => g.json)) : null;
    S.err = bad.length ? bad.map((g) => `${g.fleet}: ${g.err}`).join("; ") : null;
    // A fleet whose StarFleet Command cannot be read still has session logs: read them for the number.
    // The read covers the week (P8.SS1.SH1.T42): today's estimate and this week's come from the same answer.
    const day = localDay(), since = localWeekStart();
    const logs = await Promise.all(bad.map(async (g) => {
      const r = await hp(["usage"], isLocalFleet(g.fleet) ? { since, json: true } : { fleet: g.fleet, since, json: true }, 60000);
      return r.ok ? r.json : null;
    }));
    S.logs = bad.length ? logSpend(logs.filter(Boolean), day) : null;
    S.logsWeek = bad.length ? logSpend(logs.filter(Boolean), day, since) : null;
    cx.notify();
  });
}

function bars(t, groups) {
  const hi = Math.max(1e-9, ...groups.map((g) => g.cost_usd));
  return v_flex().gap(T.sp.sm).px(T.pad.card).pb(T.pad.card)
    .children(groups.map((g, i) => h_flex().id(`mp-sp-b${i}`).gap(T.sp.md).items_center()
      .tooltip(`${g.id}: ${usd(g.cost_usd)} · ${g.requests} request${g.requests === 1 ? "" : "s"} · ${fmtTok(g.input)} in, ${fmtTok(g.output)} out`)
      .child(div().flex_none().w(120).truncate().text_size(T.text.sm).text_color(g.attributed ? t.foreground : t.dim).child(g.id))
      .child(div().flex_1().min_w(0).h(8).rounded(2).bg(t.raised)
        .child(div().h_full().rounded(2).bg(INFO).w(`${Math.max(g.cost_usd > 0 ? 2 : 0, Math.round((100 * g.cost_usd) / hi))}%`)))
      .child(div().flex_none().w(64).text_right().text_size(T.text.xs).text_color(t.muted).child(usd(g.cost_usd)))));
}

function shieldCard(t, ships) {
  return card(t, "mp-sp-shields").child(cardHeader(t, "Shields", null, "Hosted spend against each Ship's limit"))
    .child(ships.length === 0 ? empty(t, "No Ship has launched yet.")
      : v_flex().gap(T.sp.md).px(T.pad.card).pb(T.pad.card).children(ships.map((s, i) => {
        const pct = shieldPct(s);
        return h_flex().id(`mp-sp-s${i}`).gap(T.sp.md).items_center()
          .tooltip(s.shield_usd == null ? `${s.ship}: no shield set` : `${s.ship}: ${usd(s.spent_usd)} of ${usd(s.shield_usd)}`)
          .child(ring(`sp-${s.ship}-${pct}`, pct, shieldColor(pct), t.raised, 28, 4))
          .child(v_flex().flex_1().min_w(0)
            .child(div().truncate().text_size(T.text.sm).child(s.ship))
            .child(div().text_size(T.text.xs).text_color(t.dim).child(s.shield_usd == null ? "no shield" : `${usd(s.spent_usd)} of ${usd(s.shield_usd)}`)))
          .child(div().flex_none().text_size(T.text.xs).text_color(t.muted).child(s.shield_usd == null ? "" : `${usd(s.remaining_usd)} left`));
      })));
}

function usageCard(t, agents) {
  const row = (a) => {
    const color = a.agent === "codex" ? CODEX : CLAUDE;
    const name = a.agent === "codex" ? "Codex" : "Claude Code";
    return v_flex().id(`mp-sp-a-${a.agent}`).gap(T.sp.xs)
      .child(h_flex().gap(T.sp.md).items_center()
        .child(div().flex_none().size(8).rounded(2).bg(color))
        .child(div().flex_1().min_w(0).text_size(T.text.sm).font_medium().child(name))
        .child(div().flex_none().text_size(T.text.sm).child(`${fmtTok(a.log_tokens)} tokens`))
        .child(div().flex_none().w(64).text_right().text_size(T.text.xs).text_color(t.muted).child(`~${usd(a.log_cost_usd)}`)))
      .child(div().pl(16).text_size(T.text.xs).text_color(a.outside_gateway ? WARN : t.dim)
        .child(a.outside_gateway
          ? `${fmtTok(a.outside_tokens)} tokens did not pass through StarFleet Command`
          : a.log_tokens ? "All through StarFleet Command" : "Nothing recorded today"));
  };
  return card(t, "mp-sp-usage").child(cardHeader(t, "Claude Code and Codex", null, "Session logs, today; cost is an estimate"))
    .child(v_flex().gap(T.sp.lg).px(T.pad.card).pb(T.pad.card).children(agents.map(row)));
}

// Reads the panel when it is older than 30 s or the fleet selector changed; the Spend page and the
// Dashboard's "Spend today" tile (P8.SS1.SH1.T39) share this one read and its answer.
export function ensureSpend(cx) {
  if (!S.loading && (Date.now() - S.at > 30000 || S.sel !== selectedFleet())) refresh(cx);
}
// The Dashboard tile: the same number the Spend page shows. Through StarFleet Command when it can be read,
// else the session-log estimate, else why there is none. { value, sub, tone: "ok" | "dim" | "bad" | "wait" }.
export function spendTile(st = S) {
  const p = st.panel, L = st.logs;
  if (p) {
    const n = p.total?.requests ?? 0;
    return {
      value: n > 0 ? usd(p.total.cost_usd) : "$0",
      sub: `${n} request${n === 1 ? "" : "s"} · through StarFleet Command${st.err ? " · some fleets not read" : ""}`,
      tone: n > 0 ? "ok" : "dim",
    };
  }
  if (st.err && L) {
    const text = logSpendText(L);
    return { value: text.startsWith("~") ? text : "—", sub: text.startsWith("~") ? "estimate from session logs" : text, tone: "dim" };
  }
  if (st.err) return { value: "—", sub: spendErrorTitle(st.err), tone: "bad" };
  return { value: "…", sub: "reading spend", tone: "wait" };
}

// This week's money (P8.SS1.SH1.T42): the last 7 days to today from the same read. The panel's week total
// (fleetctl spend panel's `week`) when StarFleet Command was read, else the session-log estimate for the week.
export function spendWeek(st = S) {
  const p = st.panel, W = st.logsWeek;
  if (p?.week) {
    const n = p.week.total?.requests ?? 0;
    return { value: n > 0 ? usd(p.week.total.cost_usd) : "$0", sub: `${p.week.since} to ${p.week.until} · ${n} request${n === 1 ? "" : "s"}${st.err ? " · some fleets not read" : ""}`, tone: n > 0 ? "ok" : "dim" };
  }
  if (W && (st.err || p)) {
    const text = logSpendText(W);
    return { value: text.startsWith("~") ? text : "—", sub: text.startsWith("~") ? "estimate from session logs, last 7 days" : "No usage in the logs this week", tone: "dim" };
  }
  if (p) return { value: "—", sub: "this week not read: that fleet's fleetctl has no week total yet", tone: "dim" };
  if (st.err) return { value: "—", sub: spendErrorTitle(st.err), tone: "bad" };
  return { value: "…", sub: "reading spend", tone: "wait" };
}
// One line for a narrow bar (the LCARS frame's status line, seen from every space, the First Mate's HQ included).
export function moneyLine(st = S) {
  const d = spendTile(st), w = spendWeek(st);
  return `${d.value} TODAY · ${w.value} THIS WEEK`;
}
// Money spent in dollars, large and plain: today and this week, the Spend page's read (P8.SS1.SH1.T42). Shown on
// the Dashboard, every spacedock's Overview and the All machines page; a click opens the Spend page.
export function moneyStrip(t, id, cx) {
  ensureSpend(cx);
  const cell = (cid, label, x) => v_flex().id(cid).flex_1().min_w(0).px(T.pad.card).py(T.sp.lg).gap(T.sp.xs)
    .child(div().text_size(T.text.sm).font_medium().text_color(t.muted).child(label))
    .child(div().text_size(T.text.display).line_height(`${T.lh.display}px`).font_semibold()
      .text_color(x.tone === "bad" ? BAD : x.tone === "ok" ? t.foreground : t.dim).child(x.value))
    .child(div().text_size(T.text.xs).text_color(t.dim).truncate().child(x.sub));
  return h_flex().id(id).w_full().rounded(T.r.panel).bg(t.surface).border_1().border_color(t.border).overflow_hidden()
    .cursor_pointer().hover((s) => s.bg(t.hover)).tooltip("Open the Spend page")
    .on_click(() => { setShared("mp.view", { kind: "spend" }); showCenter("mp-view"); })
    .child(cell(`${id}-today`, "Spent today", spendTile()))
    .child(cell(`${id}-week`, "Spent this week", spendWeek()).border_l_1().border_color(t.border));
}

export function spendView(ws, t, cx) {
  ensureSpend(cx);
  const p = S.panel;
  const bar = fleetBar(t, cx, "mp-sp-fleet");
  if (!p) {
    const L = S.logs;
    return v_flex().gap(12).child(bar)
      .child(S.err ? spendBanner(t, S.err) : skeleton(t, 6))
      .when(Boolean(S.err && L), (e) => e.child(logCard(t, L)).child(usageCard(t, L.agents)));
  }
  const chip = (k, label) => h_flex().id(`mp-sp-f-${k}`).h(22).px(T.sp.md).rounded(T.r.chip).items_center().cursor_pointer().text_size(T.text.sm).font_medium()
    .bg(S.by === k ? t.surface : "#00000000").text_color(S.by === k ? t.foreground : t.muted)
    .on_click((_e, cx) => { S.by = k; cx.notify(); }).child(label);
  const groups = p.by[S.by] ?? [];
  return v_flex().gap(12)
    .child(bar)
    .when(Boolean(S.err), (e) => e.child(spendBanner(t, S.err)))
    .when(Boolean(S.err && S.logs && S.logs.tokens), (e) => e.child(logCard(t, S.logs)))
    .child(card(t, "mp-sp-total").child(cardHeader(t, "Spend today", null, `${p.day} · through StarFleet Command`))
      .child(h_flex().px(T.pad.card).pb(T.pad.card).gap(24).items_end()
        .child(p.total.requests > 0
          ? div().text_size(T.text.xl).font_semibold().child(spendTotalText(p))
          : div().text_size(T.text.xl).font_semibold().text_color(t.dim).child(spendTotalText(p)))
        .child(div().text_size(T.text.sm).text_color(t.dim).child(`${p.total.requests} request${p.total.requests === 1 ? "" : "s"} · ${fmtTok(p.total.input)} in · ${fmtTok(p.total.output)} out`
          + (p.total.local_requests ? ` · ${p.total.local_requests} local, not priced` : "")))))
    .child(card(t, "mp-sp-by").child(cardHeader(t, "Spend by", h_flex().p(2).gap(2).rounded(T.r.ctrl).bg(t.raised).children(DIMS.map(([k, l]) => chip(k, l)))))
      .child(groups.length ? bars(t, groups) : empty(t, "No requests recorded today.")))
    .child(h_flex().gap(12).items_start()
      .child(v_flex().flex_1().min_w(0).child(shieldCard(t, p.ships)))
      .child(v_flex().flex_1().min_w(0).child(usageCard(t, p.agents))));
}
