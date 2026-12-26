// The fleet selector (plan task 120, decision D17): every panel shows one fleet or all fleets together.
// The choices come from `fleetctl fleet ls --json`: every fleet in the one order every machine shows (the real
// machines by name, then the hosted containers by name, task P10.SS1.SH1.T93; a mark on one that cannot be
// reached), then "All fleets". This machine is named as the other machines name it, never "This fleet". The choice is shared("mp.fleet"): "local" (this fleet), a fleet's name,
// or "all" (the default). A one-fleet choice lasts only for the app session it was made in (bug B27). The topology, spend, decisions, tactical board and pull request panels read through it, and an
// action (answering a decision, creating a task, approving a merge, focusing a terminal) goes to the fleet that
// owns the row it came from. The pure parts (choices, merging, filtering) import nothing from the GUI.
import { div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { T } from "./tokens.js";
import { NOT_JOINED } from "./fleetroster.js";
import { fleetData, fleetctlFor, isLocalFleet, demo, arr, OK, WARN, BAD, sessionFleet, chooseFleet, fleetLabel, liveUsable, liveHere, liveFleetListingNow, awayText } from "./lib.js";

export const ALL = "all";

// Task P10.SS1.SH1.T68: identify hosted containers (loopback, --via, temporary or relayed) and canonical host
// names across both `fleet ls` and `sector ls`, so the host machine (the Mac) and every peer agree on which
// members are test containers and which real machine owns a shared project.
const canonHost = (s) => String(s ?? "").trim().toLowerCase().replace(/\.local$/, "");
const targetHost = (target) => {
  let t = String(target ?? "").trim().replace(/^ssh:\/\//i, "");
  const at = t.lastIndexOf("@");
  if (at >= 0) t = t.slice(at + 1);
  if (t.startsWith("[")) return t.slice(1, t.indexOf("]") < 0 ? undefined : t.indexOf("]")).toLowerCase();
  const colons = t.split(":").length - 1;
  if (colons === 1) t = t.slice(0, t.indexOf(":"));
  return t.toLowerCase();
};
export const isLoopbackTarget = (target) => {
  const h = targetHost(target);
  return h === "localhost" || h === "::1" || h === "0:0:0:0:0:0:0:1" || /^127\.\d+\.\d+\.\d+$/.test(h);
};
const sectorMeta = (name, sectors) => {
  const k = String(name ?? "");
  const m = arr(sectors?.machines).find((x) => x?.name === k);
  const mb = arr(sectors?.members).find((x) => x?.name === k);
  return {
    hosted: Boolean(m?.temporary || m?.via || isLoopbackTarget(m?.target) || mb?.how === "through" || isLoopbackTarget(mb?.target)),
    host: canonHost(m?.host ?? (mb?.how === "this_machine" ? mb.name : "") ?? ""),
  };
};

/** The entries of the selector from `fleetctl fleet ls --json`: every fleet in the one order, then all fleets. */
export function fleetChoices(json, sectors = null, here = null) {
  const raw = arr(json?.fleets);
  const out = [];
  const seen = new Set();
  const localHost = canonHost(here?.host ?? here?.name ?? arr(sectors?.members).find((x) => x?.how === "this_machine")?.name ?? "");
  // Task P10.SS1.SH1.T93: what the other machines call this one (herdr-core's name for it), so every machine's
  // selector reads the same.
  const mine = String(arr(sectors?.members).find((x) => x?.how === "this_machine" && x?.name)?.name ?? "") || "This fleet";
  const hasMeta = Boolean(sectors || here);
  const add = (name, f, reason) => {
    const local = Boolean(f?.local) || name === "local";
    const key = local ? "local" : String(name);
    if (seen.has(key)) return;
    seen.add(key);
    const reachable = reason === undefined && f?.reachable !== false && f?.compatible !== false;
    const sec = local ? { hosted: false, host: localHost } : sectorMeta(key, sectors);
    out.push({
      value: key,
      label: local ? mine : String(name),
      local,
      // The machine this fleet is reached through (`fleet ls` marks a container behind the Mac so; bug B47). Its
      // spacedocks are clones of that machine's, so a decision both list belongs to that machine (task P10.SS1.SH1.T75).
      via: f?.via ? String(f.via) : "",
      // Hosted container/sandbox (relayed via another machine, or loopback/temporary on its host; task P10.SS1.SH1.T68).
      hosted: !local && Boolean(f?.hosted || f?.via || sec.hosted),
      // Canonical host name (lower case, without .local) when known from `here`/`sectors`.
      host: sec.host || (!local && hasMeta ? canonHost(key) : ""),
      reachable,
      reason: reachable ? "" : String(reason ?? f?.reason ?? f?.error ?? (f?.compatible === false ? "a different fleetctl version" : "no answer")),
    });
  };
  for (const f of raw) if (f && typeof f === "object" && f.name) add(String(f.name), f);
  for (const u of arr(json?.unreachable)) if (u?.name) add(String(u.name), { ...(u.via ? { via: u.via } : {}), ...(u.hosted ? { hosted: true } : {}) }, u.reason ?? "no reason given");
  if (!seen.has("local")) out.push({ value: "local", label: mine, local: true, via: "", hosted: false, host: localHost, reachable: true, reason: "" });
  out.sort((a, b) => Number(a.hosted) - Number(b.hosted) || a.label.localeCompare(b.label));
  return [...out, { value: ALL, label: "All fleets", local: false, via: "", hosted: false, host: "", reachable: true, reason: "", all: true }];
}

/** The fleets a panel reads for the selection: one name, or every reachable fleet for "all" (the default). */
export function targetFleets(selection, choices) {
  const sel = String(selection || ALL);
  const list = arr(choices);
  if (sel === ALL) return list.filter((c) => !c.all && c.reachable).map((c) => c.value);
  return [sel];
}

/** Does the selection show this fleet's rows? */
export const showsFleet = (selection, fleet) => {
  const sel = String(selection || ALL);
  return sel === ALL || sel === (isLocalFleet(fleet) ? "local" : String(fleet));
};

/** The spacedocks of the chosen fleet or fleets. */
export const filterByFleet = (items, selection) => arr(items).filter((x) => x?.loose || showsFleet(selection, x?.fleet));

/**
 * The line a filtered list shows at its top (bug B9): a saved "This fleet" choice hid the other machines'
 * spacedocks with nothing on the page saying so. null when every fleet is shown; else { label, tip, shown,
 * hidden, fleet }, where `label` names the fleet shown, how many spacedocks it hides and the one click back.
 */
export function fleetFilterNote(selection, items, choices = []) {
  const sel = String(selection || ALL);
  if (sel === ALL) return null;
  const all = arr(items).filter((x) => x && !x.loose);
  const shown = filterByFleet(all, sel).length;
  const hidden = all.length - shown;
  const c = arr(choices).find((x) => x?.value === sel);
  const name = c?.label ?? (sel === "local" ? fleetLabel("local") : sel);
  const hid = hidden ? `${hidden} spacedock${hidden === 1 ? "" : "s"} on other machines hidden` : "no other machine's spacedocks hidden";
  return {
    fleet: sel,
    shown,
    hidden,
    label: `Showing ${name} only · ${hid} · click to show all fleets`,
    tip: `The fleet selector is set to ${name}, so this list shows ${name}'s spacedocks only. Click to show every fleet's spacedocks.`,
  };
}

const sumKeys =["requests", "input", "output", "cost_usd", "cost_cents", "local_requests", "local_tokens"];
const addTotals = (a, b) => { const o = { ...a }; for (const k of sumKeys) o[k] = (Number(a?.[k]) || 0) + (Number(b?.[k]) || 0); return o; };

/** Add spend panels (`fleetctl spend panel --json`) of several fleets together. One panel is returned unchanged. */
export function mergeSpendPanels(panels) {
  const list = arr(panels).filter(Boolean);
  if (list.length === 1) return list[0];
  if (list.length === 0) return null;
  const first = list[0];
  const by = {};
  for (const dim of Object.keys(first.by ?? {})) {
    const m = new Map();
    for (const p of list) for (const g of arr(p.by?.[dim])) {
      const cur = m.get(g.id);
      m.set(g.id, cur ? { ...addTotals(cur, g), id: g.id, attributed: cur.attributed || g.attributed } : { ...g });
    }
    by[dim] = [...m.values()].sort((a, b) => b.cost_usd - a.cost_usd || String(a.id).localeCompare(String(b.id)));
  }
  const agents = new Map();
  for (const p of list) for (const a of arr(p.agents)) {
    const cur = agents.get(a.agent);
    agents.set(a.agent, cur ? {
      ...cur, log_tokens: cur.log_tokens + a.log_tokens, log_cost_usd: cur.log_cost_usd + a.log_cost_usd,
      gateway_tokens: cur.gateway_tokens + a.gateway_tokens, outside_tokens: cur.outside_tokens + a.outside_tokens,
      outside_gateway: cur.outside_gateway || a.outside_gateway,
    } : { ...a });
  }
  return {
    day: first.day, period: first.period,
    total: list.reduce((t, p) => addTotals(t, p.total), {}),
    by,
    ships: list.flatMap((p) => arr(p.ships)),
    agents: [...agents.values()],
    // Tokens by Task (task P20.SS2.SH1.T2): each fleet's rows together, the biggest first.
    tokens_by_task: list.flatMap((p) => arr(p.tokens_by_task)).sort((a, b) => b.total - a.total),
    token_drift_percent: first.token_drift_percent,
    // This week (P8.SS1.SH1.T42): added up when every fleet's fleetctl gave one; else none, not a part-total.
    week: list.every((p) => p.week) ? { since: first.week.since, until: first.week.until, total: list.reduce((t, p) => addTotals(t, p.week.total), {}) } : null,
    // This month (P8.SS1.SH1.T47): the same rule.
    month: list.every((p) => p.month) ? { since: first.month.since, until: first.month.until, total: list.reduce((t, p) => addTotals(t, p.month.total), {}) } : null,
  };
}

/** Put the fleets' bearings documents (`fleetctl bearings --json`) in one; every group says which fleet owns it. */
export function mergeBearings(docs) {
  const out = { decisions: [], answered: [], work: [] };
  for (const { fleet, json } of arr(docs)) {
    const f = isLocalFleet(fleet) ? "local" : String(fleet);
    for (const k of ["decisions", "answered", "work"]) for (const g of arr(json?.[k])) out[k].push({ ...g, fleet: f });
    // Answers origin does not have (task P4.SS1.SH1.T9); the key is there only when some fleet has one.
    for (const g of arr(json?.unsynced)) (out.unsynced ??= []).push({ ...g, fleet: f });
  }
  return out;
}

/** The topology's fleets (`fleetctl topology --json`) that the selection shows. */
export const topologyFleets = (fleets, selection) => arr(fleets).filter((f) => showsFleet(selection, f.name));

// ------------------------------------------------------------ the shared choice and the listing
const L = (globalThis.__fvFleetList ??= { at: 0, busy: 0, choices: fleetChoices(null), flight: null });

// Bug B27: a one-fleet choice lasts only for the app session it was made in; a saved one from an earlier session
// (or from before a hot reload) reads as "all" (lib.js sessionFleet).
export const selectedFleet = () => sessionFleet();
export function setSelectedFleet(value) {
  chooseFleet(value || ALL);
}

/**
 * The listing, read at most every ten seconds.
 * Bug B19: while the very first listing was being read, a second caller got the list the mod starts with, which
 * names this fleet only. The Dashboard asks twice at once (tokens, then spend), so for its first 30 seconds "All
 * fleets" spend was this machine's alone, with nothing saying so (the Mac showed ~$0.57 today where the two
 * machines had spent ~$69). A caller now waits for that first listing. Once a listing has been read, a caller
 * during a later read gets the last one, as before (after a mod reload a read in flight never settles).
 */
export async function loadFleetChoices(force = false) {
  if (demo()) return L.choices;
  // Task P26.SS4.SH1.T1: with the live store the fleets are in memory: no fleet-wide read to list them.
  if (liveUsable()) return useLiveChoices(liveFleetListingNow(), liveHere());
  if (!force && Date.now() - L.at < 10000) return L.choices;
  if (!force && L.busy && Date.now() - L.busy < 30000) return !L.at && L.flight ? L.flight : L.choices;
  L.busy = Date.now();
  L.flight = (async () => {
    try {
      const f = await fleetData(); // the fleet-wide refresh lists the fleets (plan task 157)
      keepChoices(fleetChoices(f?.fleets ?? null, f?.sectors ?? null, f?.here ?? null));
    } catch {} finally { L.busy = 0; L.at = Date.now(); }
    return L.choices;
  })();
  return L.flight;
}
export const fleetChoicesNow = () => L.choices;
/**
 * Task P26.SS4.SH1.T1: the selector's choices from the live values (`fleet ls`'s shape: { fleets, unreachable }), with no
 * fleetctl call. The same array while the choices read alike, so the groups built from it are kept.
 */
export function useLiveChoices(listing, here = null) {
  const next = fleetChoices(listing, null, here);
  // A listing a fleet-wide read gave (richer: hosts, routes) stays while it names the same fleets alike.
  const key = (list) => list.map((c) => `${c.value}:${c.reachable}${c.reason === NOT_JOINED ? ":connected" : ""}`).sort().join("|");
  if (key(next) !== key(L.choices)) keepChoices(next);
  L.at = Date.now();
  return L.choices;
}
// The same array while a read says the same thing: the decision groups are kept by it (decisions.js builtFor), so
// a new array on every read rebuilt them inside the Dashboard's draw (task P10.SS1.SH1.T82).
function keepChoices(next) {
  if (JSON.stringify(next) !== JSON.stringify(L.choices)) L.choices = next;
}

/** Read one command of every fleet the selection names: [{ fleet, ok, json, err }]. */
export async function readSelected(selection, positional, options = {}, timeout = 60000) {
  const choices = await loadFleetChoices();
  const names = targetFleets(selection, choices);
  return Promise.all(names.map(async (fleet) => {
    const r = await fleetctlFor(fleet, positional, options, timeout).catch((e) => ({ ok: false, json: null, err: String(e?.message ?? e) }));
    return { fleet, ok: Boolean(r.ok && r.json), json: r.json ?? null, err: r.ok ? "" : r.err || "no answer" };
  }));
}

/** Each selected fleet's `bearings --json`, from the fleet-wide refresh (plan task 157): [{ fleet, ok, json, err }]. */
export async function selectedBearings(selection, fresh = false) {
  // Derive choices and groups from the same fleetData answer so a machine that went offline (ROG) is marked
  // unreachable in lock-step and never raises a spurious "not listed" read error (task P10.SS1.SH1.T68).
  const data = await fleetData({ fresh });
  if (data?.fleets) {
    keepChoices(fleetChoices(data.fleets, data.sectors ?? null, data.here ?? null));
    L.at = Date.now();
  }
  const choices = data?.fleets ? L.choices : await loadFleetChoices();
  const names = targetFleets(selection, choices);
  const groups = arr(data?.groups);
  return names.map((fleet) => {
    const g = groups.find((x) => (isLocalFleet(x?.fleet) ? "local" : String(x?.fleet)) === (isLocalFleet(fleet) ? "local" : String(fleet)));
    const json = g?.bearings ?? null;
    const c = choices.find((x) => x.value === fleet);
    return { fleet, ok: Boolean(json), json, err: json ? "" : c && !c.reachable ? c.reason || "unreachable" : g ? "no answer" : "not listed" };
  });
}

/** The selector: one chip per fleet, a red dot on one that cannot be reached, and "All fleets". */
export function fleetBar(t, cx, idPrefix = "mp-fleet") {
  const sel = selectedFleet();
  const choices = fleetChoicesNow();
  if (!L.at && !L.busy) cx?.spawn?.(async (cx2) => { await loadFleetChoices(); cx2.notify(); });
  return h_flex().id(`${idPrefix}-bar`).gap(T.sp.xxs).items_center().flex_wrap()
    .child(div().flex_none().text_size(T.text.xs).text_color(t.dim).child("Fleet"))
    .children(choices.map((read) => {
      // The list of fleets is some seconds old: a machine every count has left out is not a green one here (task P30.SS1.SH1.T63).
      const away = read.all || read.local ? "" : awayText(read.value);
      const c = away ? { ...read, reachable: false, reason: away } : read;
      const on = sel === c.value;
      const outside = !c.reachable && c.reason === NOT_JOINED; // it is connected (task P30.SS1.SH1.T37)
      return h_flex().id(`${idPrefix}-${c.value}`).h(22).px(T.sp.md).gap(T.sp.sm).rounded(T.r.chip).items_center().cursor_pointer()
        .bg(on ? t.surface : "#00000000").when(!on, (e) => e.hover((s) => s.bg(t.hover)))
        .tooltip(c.reachable ? c.label : outside ? `${c.label} is connected and ${NOT_JOINED}` : `${c.label} cannot be reached: ${c.reason}`)
        .on_click((_e, cx2) => { setSelectedFleet(c.value); cx2.notify(); })
        .when(!c.all, (e) => e.child(div().flex_none().size(T.dot).rounded_full().bg(c.reachable ? OK : outside ? WARN : BAD)))
        .child(div().text_size(T.text.sm).font_medium().text_color(on ? t.foreground : c.reachable ? t.muted : outside ? WARN : BAD).child(c.reachable ? c.label : `${c.label} · ${outside ? "not joined" : "unreachable"}`));
    }));
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./fleetsel.js";
import { registerMod } from "./modreg.js";
registerMod("fleetsel", SELF_MOD);
