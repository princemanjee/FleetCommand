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
