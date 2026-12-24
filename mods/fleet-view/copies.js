// One project, several copies (plan task P9.SS1.SH2.T6). The same project registered on more than
// one machine (or twice on one) shows as one project with the machine named on each copy, and
// the copy that holds the in-flight Tasks is marked. Pure: no fleetctl, no screen.

// The key two registrations share when they are the same project: the normalized remote the
// spacedock list gives, else the name.
export const projectKey = (p) => (p.remote ? `r:${p.remote}` : `n:${String(p.name ?? "").toLowerCase()}`);

// In-flight Tasks of a plan: the Tasks being worked ("doing").
export const inFlightCount = (plan) => (Array.isArray(plan) ? plan : []).filter((x) => x && x.level === "task" && x.status === "doing").length;

// Group spacedocks by project and return, for every project with more than one copy,
// { key, name, copies: [{ slug, fleet, machine, path, inFlight, holdsWork }] }.
// `inFlight` maps a slug to its count (copies it does not list count as 0). The copy with the
// most in-flight Tasks holds the work; with none in flight, no copy is marked.
export function projectCopies(projects, inFlight = {}) {
  const by = new Map();
  for (const p of projects ?? []) {
    if (!p || p.loose || p.missing) continue;
    const k = projectKey(p);
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(p);
  }
  const out = [];
  for (const [key, list] of by) {
    if (list.length < 2) continue;
    const copies = list.map((p) => ({
      slug: p.slug,
      fleet: p.fleet,
      machine: p.fleetLabel || p.fleetName || String(p.fleet),
      path: p.portable || p.path,
      inFlight: Number(inFlight[p.slug] ?? 0),
      holdsWork: false,
    }));
    const most = Math.max(...copies.map((c) => c.inFlight));
    if (most > 0) for (const c of copies) c.holdsWork = c.inFlight === most;
    out.push({ key, name: list[0].name, copies });
  }
  return out;
}

// What the sidebar says on one copy: null for a project with one copy.
export function copyNote(slug, groups) {
  for (const g of groups ?? []) {
    const me = g.copies.find((c) => c.slug === slug);
    if (!me) continue;
    const others = g.copies.filter((c) => c.slug !== slug);
    const where = others.map((c) => `${c.machine}${c.holdsWork ? " (holds the in-flight Tasks)" : ""}`).join(", ");
    return {
      text: me.holdsWork ? "has the work" : `also on ${others.map((c) => c.machine).join(", ")}`,
      tip: `${me.machine} copy${me.holdsWork ? " holds the in-flight Tasks" : ""}; also on ${where}`,
      holdsWork: me.holdsWork,
    };
  }
  return null;
}

export const STRAY_REMOVE_NOTE = "Nothing was removed. Removing a stray clone needs your word each time.";

// Duplicate clones of one registered spacedock on the same machine (P1.SS2.SH1.T9):
// returns null when there are no strays, otherwise which copy is registered and which are strays.
export function straySummary(project) {
  const strays = Array.isArray(project?.strays) ? project.strays.filter((s) => typeof s === "string" && s.trim() !== "") : [];
  if (!strays.length) return null;
  const count = strays.length;
  const machine = project.fleetLabel || project.fleetName || (project.local !== false ? "this machine" : String(project.fleet ?? "this machine"));
  const registered = String(project.path || project.portable || "");
  const badge = count === 1 ? "1 stray clone" : `${count} stray clones`;
  const tip = `Registered: ${registered} · ${badge} on ${machine}: ${strays.join(", ")} · ${STRAY_REMOVE_NOTE}`;
  return { count, registered, strays, machine, badge, tip, notice: STRAY_REMOVE_NOTE };
}

// Every non-loose registered spacedock that has stray clones on its machine (for Dashboard / summary banners).
export function projectsWithStrays(projects) {
  const out = [];
  for (const p of projects ?? []) {
    if (!p || p.loose) continue;
    const s = straySummary(p);
    if (s) out.push({ slug: p.slug, name: p.name, fleet: p.fleet, ...s });
  }
  return out;
}

// Sidebar right-hand status for one spacedock row: stray clones are always flagged (never hidden by
// multi-machine copy notes, working status, or waiting badges) and the tooltip names both the
// registered copy and every stray clone.
export function sidebarProjectRight(project, copy, { needN = 0, offline = false, working = 0, colors = {} } = {}) {
  const stray = straySummary(project);
  const text = project.missing ? "missing" : stray ? (copy?.holdsWork ? `${stray.badge} · has the work` : stray.badge) : copy?.text ?? null;
  // The row's status text gives way to the name when space is short (P9.SS2.SH3.T3), so the
  // tooltip always carries it whole.
  const tip = [
    project.name,
    text,
    project.fleetLabel,
    copy?.tip,
    stray?.tip,
    project.portable || project.path,
    project.missing ? "missing folder" : null,
    offline ? "a machine is offline" : null,
    working ? `${working} working` : null,
  ].filter(Boolean).join(" · ");
  if (needN) {
    return {
      badge: needN,
      ...(stray ? { dot: colors.WARN } : {}),
      tip: [`${needN} waiting for you · Ctrl+J`, stray?.tip].filter(Boolean).join(" · "),
    };
  }
  return {
    dot: project.missing ? colors.WARN : offline ? colors.BAD : stray ? colors.WARN : working ? colors.OK : null,
    text,
    tip,
  };
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./copies.js";
import { registerMod } from "./modreg.js";
registerMod("copies", SELF_MOD);
