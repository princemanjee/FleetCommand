// Fleet topology panel (plan task 93): one tree for each fleet (one for each Sector) with its spacedocks,
// each spacedock's launched Ships, and each Ship's Captain or commanding Commander, its Commanders and its
// Fighters with their Lieutenants, each with a status colour. Each fleet's First Mate heads its tree. A fleet that cannot be reached is marked.
// Clicking an agent focuses its terminal. The data is `fleetctl topology --json`; the counts line of each
// fleet (spacedocks, ships, captains, commanders, fighters) is what a `herdr-app shot` is checked against
// `fleetctl spacedock ls --json`. View kind: { kind: "topology" } (shared "mp.view").
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { agents, shared } from "herdr";
import { asOfText } from "./chatsaved.js";
import { drawRead, drawn, noteLater } from "./drawpace.js";
import { T } from "./tokens.js";
import { runRefresh, busy } from "./pagerefresh.js";
import { execFleetctl, parseEngineResult, isLocalFleet, showAgentTerminal, machineChip, agentTags, tagChips, OK, WARN, BAD, INFO, arr, toast, fleetLabel, fleetOrder, liveJoined, liveDown, offBefore, liveTopologyNow,topologyWithFleet, topologyWithCrew, terminalsKnown, crewNow, everyPageRead, livePageUnread, demo, liveNews } from "./lib.js";
import { selectedFleet, topologyFleets, fleetBar, fleetChoicesNow } from "./fleetsel.js";
import { AGENT_WORDS, agentWord } from "./crew.js";
// What an agent does, in the one table of words (task P30.SS1.SH1.T63).
const does = (a) => a.say ?? AGENT_WORDS[a.word ?? agentWord(a.state, a.task_status)];

// State word (src/adapters.ts agentState) to colour.
export const STATE_COLOR = { working: OK, blocked: WARN, error: BAD, idle: INFO, starting: "#9aa3ad", exited: "#6b6b80", unknown: "#6b6b80" };
export const stateColor = (s) => STATE_COLOR[s] ?? STATE_COLOR.unknown;

// Verification mark on a Ship row (plan task 99): pass, running or failed, from the watcher's ledger records.
export const VERIFY_COLOR = { pass: OK, running: WARN, failed: BAD };
export const VERIFY_LABEL = { pass: "pass", running: "running", failed: "failed" };
const MACHINE_TEXT = { pass: "pass", fail: "failed", running: "running", "not-run": "not run", none: "no result" };

/** Normalise a Ship's `verification` object for display on its row, or null when absent. */
export function shipVerification(ship) {
  const v = ship?.verification;
  if (!v || !VERIFY_LABEL[v.mark]) return null;
  const windows = MACHINE_TEXT[v.windows] ? v.windows : "none";
  const macos = MACHINE_TEXT[v.macos] ? v.macos : "none";
  // Paired Sectors past windows and macos, such as a Linux Sector (ADR 0003).
  const others = Object.fromEntries(
    Object.entries(v.others && typeof v.others === "object" ? v.others : {})
      .filter(([name]) => name !== "windows" && name !== "macos")
      .map(([name, st]) => [name, MACHINE_TEXT[st] ? st : "none"]),
  );
  const extra = Object.entries(others);
  const parts = [];
  // With other Sectors paired, a built-in one with no result is not in the list: leave it out.
  if (extra.length === 0 || windows !== "none") parts.push(`Windows ${MACHINE_TEXT[windows]}`);
  if (extra.length === 0 || macos !== "none") parts.push(`macOS ${MACHINE_TEXT[macos]}`);
  for (const [name, st] of extra) parts.push(`${name} ${MACHINE_TEXT[st]}`);
  return {
    mark: v.mark,
    label: VERIFY_LABEL[v.mark],
    color: VERIFY_COLOR[v.mark],
    ...others,
    windows,
    macos,
    machines: parts.join(" · "),
    tasks: arr(v.tasks),
  };
}

const S = (globalThis.__fvTopology ??= { at: 0, loading: 0, fleets: [], error: null });

// One line of text for a fleet's counts: the figures a shot is read for.
export const countsLine = (c) => `${c.spacedocks} spacedocks · ${c.ships} ships · ${c.captains} captains · ${c.commanders} commanders · ${c.fighters} fighters`;

// Flat rows of the tree: { kind, depth, text, color?, address?, name?, fleet?, verify?, key }.
export function topologyRows(fleets) {
  const rows = [];
  for (const f of arr(fleets)) {
    // Task P10.SS1.SH1.T131: a degraded member (its upgrade failed or has not finished) stays in the tree, marked with why.
    const degraded = typeof f.degraded === "string" && f.degraded ? f.degraded : null;
    rows.push({ kind: "fleet", depth: 0, key: `f:${f.name}`, text: fleetLabel(f.name), ok: f.reachable || Boolean(degraded), degraded, note: degraded ? `Degraded: ${degraded}${f.reachable ? ` · ${countsLine(f.counts)}` : ""}` : f.reachable ? f.note ?? countsLine(f.counts) : liveDown() && !offBefore(f.name) ? "not known while the live store is away" : f.unheard ? `Not connected · ${f.reason}` : `not reachable: ${f.reason ?? "no answer"}` });
    // The Orchestrator, at the top of the chain of command, heads the fleet it runs in (decision D18).
    if (f.reachable && f.orchestrator) {
      const o = f.orchestrator;
      rows.push({ kind: "agent", depth: 1, key: `a:${f.name}:${o.address}`, address: o.address, name: o.name ?? o.address, fleet: f.name, color: stateColor(o.state), text: `Orchestrator ${o.name ?? o.address}`, note: does(o) });
    }
    // Each fleet's own First Mate (decision D18): with one on each machine, both show, one under each fleet.
    if (f.reachable && f.first_mate) {
      const m = f.first_mate;
      rows.push({ kind: "agent", depth: 1, key: `a:${f.name}:${m.address}`, address: m.address, name: m.name ?? m.address, fleet: f.name, color: stateColor(m.state), text: `First Mate ${m.name ?? m.address}`, note: does(m) });
    } else if (f.reachable && f.first_mate === null) rows.push({ kind: "mate", depth: 1, key: `m:${f.name}`, text: "First Mate", note: "none running" });
    else if (f.reachable && f.local === false && f.first_mate === undefined) rows.push({ kind: "mate", depth: 1, key: `m:${f.name}`, text: "First Mate", note: "not reported (that fleet's fleetctl is older)" });
    for (const d of arr(f.spacedocks)) {
      const strays = arr(d.strays).filter(Boolean);
      const strayNote = strays.length ? `${strays.length} stray clone${strays.length === 1 ? "" : "s"}: ${strays.join(", ")}` : "";
      const note = [d.exists ? "" : "missing", strayNote].filter(Boolean).join(" · ");
      rows.push({ kind: "spacedock", depth: 1, key: `d:${f.name}:${d.name}`, text: d.name, note, stray: strays.length > 0 });
      const agent = (a, depth, role) => rows.push({
        kind: "agent", depth, key: `a:${f.name}:${a.address}`, address: a.address, name: a.name ?? a.address, fleet: f.name, color: stateColor(a.state), project: d.name,
        text: `${role} ${a.name ?? a.address}${a.lieutenant ? ` · Lieutenant ${a.lieutenant}` : ""}`, note: does(a),
      });
      for (const a of arr(d.admirals)) agent(a, 2, `Admiral${a.planet ? ` of ${a.planet}` : ""}`);
      // The Commodore of each Space Station, between the Admiral and the Captains (decision D31).
      for (const a of arr(d.commodores)) agent(a, 3, `Commodore${a.station ? ` of ${a.station}` : ""}`);
      for (const s of arr(d.ships)) {
        const verify = shipVerification(s);
        rows.push({
          kind: "ship", depth: 2, key: `s:${f.name}:${d.name}:${s.id}`, text: `Ship ${s.id}`,
          note: [s.status, `${s.commanding_officer.rank} in command`, verify?.machines].filter(Boolean).join(" · "),
          verify,
        });
        if (s.captain) agent(s.captain, 3, "Captain");
        for (const a of arr(s.commanders)) agent(a, 3, "Commander");
        for (const a of arr(s.fighters)) agent(a, 4, "Fighter");
      }
      for (const a of arr(d.loose)) agent(a, 2, a.rank === "first-mate" ? "First Mate" : a.rank === "captain" ? "Captain" : a.rank === "fighter" ? "Fighter" : "Commander");
    }
  }
  // A Task's number is one project's own: an agent's name that two projects share says which project.
  const seen = new Map();
  for (const r of rows) if (r.kind === "agent") seen.set(r.text, (seen.get(r.text) ?? 0) + 1);
  for (const r of rows) if (r.kind === "agent" && r.project && seen.get(r.text) > 1) r.text = `${r.text} · ${r.project}`;
  return rows;
}

// Task P30.SS2.SH2.T4: the tree as it was last read, drawn with its time until the new one is in, as the Dashboard's figures are.
export const TOPO_KEY = "mp.topoLast";
const KEEP_EVERY_MS = 30000;
/** More rows than a window shows. */
const KEPT_ROWS = 60;
/** Keep the tree of `fleets`, as the fleet picked shows it; at most twice a minute, and never this machine's part alone. */
export function keepTopology(fleets, now = Date.now()) {
  if (demo() || liveDown() && topoLast() || now - (S.keptAt ?? 0) < KEEP_EVERY_MS) return;
  const pick = selectedFleet(), rows = topologyRows(topologyFleets(topologyWithCrew(fleets), pick));
  if (!rows.length) return;
  S.keptAt = now;
  noteLater(TOPO_KEY, { at: now, pick, rows: rows.slice(0, KEPT_ROWS) });
}
/** The tree kept for the fleet picked now, or null. */
function topoLast() {
  try {
    const s = demo() ? null : shared(TOPO_KEY);
    return s && Number.isFinite(s.at) && s.pick === selectedFleet() && Array.isArray(s.rows) && s.rows.length ? s : null;
  } catch { return null; }
}

// Task P32.SS1.SH2.T41: what the page shows of its tree: its rows as they are drawn, the fleets to pick, and the counts.
function shownRows() {
  const last = S.at || S.error ? null : topoLast();
  return { last, rows: last ? last.rows : topologyRows(topologyFleets(topologyWithCrew(S.fleets), selectedFleet())) };
}
const pageNews = ({ last, rows } = shownRows()) => liveNews(Boolean(S.at), S.error ?? null, Boolean(S.down), last?.at ?? 0, rows, terminalsKnown() ? crewNow().working.length : null, fleetChoicesNow(), selectedFleet());
export const topologyDraw = (cx) => drawRead(S, cx, pageNews());
const due = (cx) => runRefresh(S, cx, async (cx2) => { await refresh(cx2 ?? cx); }, { silentMs: 90000 });
/** The view's own read came back: the tree is built again, and drawn where it changed. */
export function topologyRead(cx) {
  if (!busy(S)) due(cx);
}

async function refresh(cx) {
  // Out of the drawing pass first: a spawn body starts at once, and the live branch below notified while the page drew
  // ("cx.notify() is not allowed during the render phase", the PC's proof window, task P30.SS1.SH1.T13).
  await null;
  // Task P26.SS4.SH1.T3: with a store joined the tree is built from the live values: no program, no other machine.
  if (liveJoined()) {
    if (!everyPageRead()) return; // not in yet: nothing was read, so nothing is said (task P30.SS1.SH1.T19)
    S.fleets = [...topologyWithFleet(liveTopologyNow())].sort((a, b) => fleetOrder(a?.name, b?.name));
    S.error = null; S.down = false; S.at = Date.now(); S.loading = 0;
    keepTopology(S.fleets);
    topologyDraw(cx);
    return;
  }
  // Not yet known whether a store is joined, or the store is down (D4): `topology` reaches every machine, so it does not run.
  S.down = liveDown();
  if (S.down) { S.at = Date.now(); cx.notify(); return; }
  S.loading = Date.now();
  // Run directly (not through hp()): the topology is a fleetctl command with no engine verb behind it.
  let r;
  try { r = parseEngineResult(await execFleetctl(["topology", "--json"], { timeout: 90000 }), { json: true }); }
  catch (e) { r = { ok: false, json: null, err: String(e?.message ?? e), error: null }; }
  S.loading = 0;
  S.at = Date.now();
  // Task P10.SS1.SH1.T93: the one order of fleets on every machine, not this machine first.
  if (r.ok && r.json && Array.isArray(r.json.fleets)) { S.fleets = [...topologyWithFleet(r.json.fleets)].sort((a, b) => fleetOrder(a?.name, b?.name)); S.error = null; keepTopology(S.fleets); }
  else S.error = r.error?.message ?? r.err ?? "fleetctl topology failed";
  cx.notify();
}

// Opens a topology agent's terminal: local agents focus and switch the center to Terminals (or peek if
// only in hc); remote agents open a read-only peek using their `<fleet>/<address>` address.
export function openTopologyAgent(r) {
  const name = r.name ?? r.address;
  if (isLocalFleet(r.fleet)) {
    let inWin = null;
    try { inWin = arr(agents()).find((a) => a.address === r.address) ?? null; } catch {}
    return showAgentTerminal(null, name, inWin ?? { address: r.address });
  }
  const addr = String(r.address).includes("/") ? r.address : `${r.fleet}/${r.address}`;
  return showAgentTerminal(null, name, { address: addr, remote: true, machine: r.fleet });
}

export function topologyView(ws, t, cx) {
  // While the window still puts its copy together the last tree stands, and no read starts.
  if (livePageUnread()) { try { cx.timer.after(500, (cx2) => { try { cx2.notify(); } catch {} }); } catch {} }
  else if (Date.now() - S.at > 8000 && !busy(S)) due(cx);
  // The agents in it are the crew's at this draw (task P30.SS1.SH1.T63); the tree itself is read every 8 s.
  const shown = shownRows(), { last, rows } = shown;
  drawn(S, pageNews(shown));
  // Of fleets that were not read no nought and no "none" is said (the rule of mailbox.js).
  const unread = Boolean(S.error || S.down);
  const working = S.at && terminalsKnown() ? crewNow().working.length || (unread ? null : 0) : null;
  const root = v_flex().id("mp-topology").gap(2).w_full().child(
    h_flex().gap(T.sp.md).items_baseline()
      .child(div().id("mp-topology-title").text_size(T.text.lg).font_medium().text_color(t.foreground).child("Fleet topology"))
      .when(working !== null, (e) => e.child(div().id("mp-topology-working").text_size(T.text.sm).text_color(t.dim).child(`${working} agent${working === 1 ? "" : "s"} working`))),
  ).child(fleetBar(t, cx, "mp-topo-fleet"));
  if (S.error) root.child(div().id("mp-topology-err").text_size(T.text.sm).text_color(BAD).child(S.error));
  if (last) root.child(div().id("mp-topology-last").text_size(T.text.sm).text_color(t.dim).child(`The last tree, ${asOfText(last.at)}. Reading the fleets…`));
  if (!rows.length && !S.error) root.child(div().id("mp-topology-empty").text_size(T.text.sm).text_color(t.dim).whitespace_normal().child(S.down ? "The live store cannot be reached, so whether there are any fleets is not known." : S.at ? "No fleets" : "Reading the fleets…"));
  for (const r of rows) {
    const row = h_flex().id(`mp-topo-${r.key}`).h(T.h.rowDense).items_center().gap(T.sp.md).pl(r.depth * 16).min_w(0);
    if (r.kind === "agent") {
      row.child(div().flex_none().w(8).h(8).rounded_full().bg(r.color));
    } else if (r.kind === "fleet") {
      row.child(div().flex_none().w(8).h(8).rounded_full().bg(r.degraded ? WARN : r.ok ? OK : BAD));
    } else if (r.kind === "ship" && r.verify) {
      row.child(div().flex_none().w(8).h(8).rounded_full().bg(r.verify.color));
    }
    row.child(div().flex_none().text_size(T.text.sm).font_medium().text_color(r.kind === "fleet" && !r.ok ? BAD : t.foreground).child(r.text));
    if (r.kind === "agent") {
      const fullAddr = isLocalFleet(r.fleet) ? r.address : String(r.address).includes("/") ? r.address : `${r.fleet}/${r.address}`;
      // An address that names a machine is that machine's agent ("rog/t33"), whichever fleet lists it.
      row.child(machineChip(t, String(r.address).includes("/") ? String(r.address).split("/")[0] : isLocalFleet(r.fleet) ? null : r.fleet))
        .child(tagChips(t, agentTags(null, { address: fullAddr }), { compact: true }));
    }
    if (r.kind === "ship" && r.verify) {
      row.child(
        div()
          .id(`mp-topo-verify-${r.key}`)
          .flex_none()
          .px(6)
          .py(2)
          .rounded(T.r.ctrl)
          .border_1()
          .border_color(r.verify.color)
          .text_size(T.text.xs)
          .font_medium()
          .text_color(r.verify.color)
          .child(r.verify.label),
      );
    }
    if (r.note) row.child(div().flex_1().min_w(0).truncate().text_size(T.text.xs).text_color(r.kind === "fleet" && r.degraded ? WARN : r.kind === "fleet" && !r.ok ? BAD : r.stray ? WARN : t.dim).child(r.note));
    if (r.kind === "agent") {
      row.cursor_pointer().hover((s) => s.opacity(0.8)).on_click((_e, cx2) => {
        try { openTopologyAgent(r); } catch (_e) { toast("Fleet topology", `Could not open ${r.address}`, "error"); }
        cx2.notify();
      });
    }
    root.child(row);
  }
  return root;
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./topologyview.js";
import { registerMod } from "./modreg.js";
registerMod("topologyview", SELF_MOD);
