// What the program knows of the First Mate, for its own page (task P31.SS1.SH1.T45). On 30 Dec 2026 that page said "model
// unknown", "Tokens today: none" and "No activity yet" while the side list named its model. The page read one spacedock's
// session logs and the row's own terminal; the logs are filed under whichever spacedock reads the First Mate's folder, and
// the side list takes the model from the terminal the crew found.
import { agentTags, crewLive, crewNow, modelName } from "./lib.js";
import { actTokens } from "./activity.js";
import { isFirstMate, namesOfAgent, sessionModel, stepsOf } from "./activityview.js";

export const NOT_KNOWN = "not known";

/** The spacedock of this computer whose session logs hold the First Mate's newest step; else `p`. */
function logProject(projects, p, a) {
  let best = p, newest = stepsOf(p.slug, a)[0]?.t ?? 0;
  for (const q of projects) {
    if (q.fleet && q.fleet !== "local") continue;
    const t = stepsOf(q.slug, a)[0]?.t ?? 0;
    if (t > newest) [best, newest] = [q, t];
  }
  return best;
}

/** { p: the spacedock its logs are filed under, tags: its harness and model chips, model: "" when not known, tokens }. */
export function mateKnown(projects, p, a, live) {
  const q = logProject(projects, p, a);
  const row = crewNow().running.find((r) => isFirstMate(r.a));
  const tags = agentTags(row?.a ?? a, row ? crewLive(row) : live);
  const model = (tags?.model !== "default model" && tags?.model) || modelName(sessionModel(q.slug, a));
  const tokens = { today: [0, 0, 0, 0], d7: [0, 0, 0, 0], total: [0, 0, 0, 0], has: false };
  // Both of its names: the logs write "first-mate", a spacedock may list it as "First Mate".
  for (const name of namesOfAgent(a)) {
    const one = actTokens(q.slug, name);
    if (!one.has) continue;
    tokens.has = true;
    for (const k of ["today", "d7", "total"]) tokens[k] = tokens[k].map((v, i) => v + one[k][i]);
  }
  return { p: q, model, tags: tags && { ...tags, model: model || `model ${NOT_KNOWN}` }, tokens };
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./agentview.js";
import { registerMod } from "./modreg.js";
registerMod("agentview", SELF_MOD);
