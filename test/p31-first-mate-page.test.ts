// Task P31.SS1.SH1.T45: the First Mate's own page shows the model, the tokens of today and the last activity the program
// knows, the same model as the side list; where it knows none it says "not known".
import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { allText } from "../src/screen-check-host.ts";
import {
  resetSharedStore,
  setRecordElements,
  setTerminalsList,
} from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
type Any = any;
const load = (file: string): Promise<Any> =>
  import(
    pathToFileURL(join(import.meta.dir, "..", "mods", "fleet-view", file)).href
  );
const work = await load("workspace.js");
const views = await load("activityview.js");
const activity = await load("activity.js");
await load("sidebar.js");

const G = globalThis as Any;
const theme = new Proxy({}, { get: () => "#888888" });
const HARBOR = "local:Harbor";
const DOCK = "local:Dock";

const term = {
  address: "t1",
  name: "first-mate",
  state: "live",
  cwd: "/w",
  argv: ["claude"],
  status: "working",
  labels: {
    "fleet.class": "claude-code",
    "fleet.role": "first-mate",
    "fleet.spacedock": "Harbor",
  },
};
const project = (slug: string, agents: Any[] = []) => ({
  name: slug.split(":")[1],
  slug,
  fleet: "local",
  local: true,
  path: `/${slug.split(":")[1]}`,
  machines: [],
  agents,
  tasks: [],
  events: [],
});
const harbor = (name = "first-mate") =>
  project(HARBOR, [
    {
      name,
      address: "t1",
      firstMate: true,
      class: "claude-code",
      role: "First Mate",
      machines: [],
      sudo: [],
    },
  ]);
/** This computer's session logs of one spacedock, holding one step and the tokens of today by the First Mate. */
function log(slug: string) {
  const t = Date.now() - 120_000;
  G.__fvActivity.P[slug] = {
    v: 0,
    files: {},
    items: [
      { t, k: "bash", l: "Land the fix", a: "first-mate", s: "s1", x: "ok" },
    ],
    days: {
      [activity.dayOf(Date.now())]: {
        "first-mate\tclaude": [1000, 200, 30, 4],
      },
    },
    models: { "first-mate": { "claude-opus-5-6": [1000, 200, 30, 4] } },
    tools: {},
    toolDays: {},
    errors: {},
    sessions: { s1: { a: "first-mate", model: "claude-opus-5-6" } },
  };
}
function open(projects: Any[], status = "working", labels: Any = {}) {
  setRecordElements(true);
  setTerminalsList([
    { ...term, status, labels: { ...term.labels, ...labels } },
  ]);
  G.__fvLastAll.list = projects;
  const p = projects[0];
  const w = Object.create(work.Workspace.prototype);
  Object.assign(w, {
    machines: [{ name: "alpha", here: true }],
    projects,
    events: [],
    eventsOf: p.slug,
    width: 1200,
    contentW: () => 1100,
    reload: () => {},
  });
  return allText(w.agentPage(theme, p, p.agents[0].name)).join(" | ");
}
afterEach(() => {
  setRecordElements(false);
  setTerminalsList([]);
  G.__fvLastAll.list = [];
  G.__fvCrewSeen?.clear();
  delete G.__fvActivity.P[HARBOR];
  delete G.__fvActivity.P[DOCK];
});
afterAll(() => resetSharedStore());

describe("the First Mate's page", () => {
  it("shows the model the side list shows, today's tokens and the last activity", () => {
    log(HARBOR);
    const p = harbor();
    // The model is the one its terminal was started with, as `agent ls` prints it (task P32.SS1.SH2.T51).
    const text = open([p], "working", { "fleet.model": "claude-opus-5-6" });
    const side = views.shownTags(HARBOR, p.agents[0], { address: "t1" }, true);
    expect(side.model).toBe("Opus 5.6");
    expect(text).toContain(`Model | ${side.model}`);
    expect(text).toContain("Tokens today · 7d | 1.2K · 1.2K");
    expect(text).toContain("Last active | now");
    expect(text).toContain("Land the fix");
    expect(text).not.toContain("not known");
  });

  it("reads the log filed under another spacedock, under either of its names", () => {
    log(DOCK);
    const text = open([harbor("First Mate"), project(DOCK)]);
    expect(text).toContain("Model | Opus 5.6");
    expect(text).toContain("Tokens today · 7d | 1.2K · 1.2K");
    expect(text).toContain("Land the fix");
    expect(text).not.toContain("model unknown");
    expect(text).not.toContain("No activity yet");
  });

  it("says not known where no log tells it", () => {
    G.__fvActivity.polls = 1;
    // An idle terminal: one that works now is itself a last activity.
    const text = open([harbor()], "idle");
    expect(text).toContain("model not known");
    expect(text).toContain("Model | not known");
    expect(text).toContain("Tokens today · 7d | not known");
    expect(text).toContain("Last active | not known");
    expect(text).toContain("Last activity not known.");
  });
});
