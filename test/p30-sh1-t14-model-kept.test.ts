// P30.SS2.SH1.T14: the model an agent's sessions ran is kept between draws, until that agent has a new record.
import { describe, expect, it } from "bun:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import "./herdr-mod-mock.ts";

const load = (f: string) =>
  import(
    pathToFileURL(join(import.meta.dir, "..", "mods", "fleet-view", f)).href
  );
const view = await load("activityview.js");
await load("activity.js");
// biome-ignore lint/suspicious/noExplicitAny: the mod's own store of what it read
const store = (globalThis as any).__fvActivity;

let walked = 0;
let at = 1;
/** One step of an agent. `walked` counts the steps the search for a session looks at. */
const step = (a: string, s?: string) => ({
  a,
  t: at++,
  k: "bash",
  l: "bun test",
  get s() {
    walked++;
    return s;
  },
});
const project = (slug: string, items: object[], sessions: object = {}) => {
  store.P[slug] = { items, sessions, days: {}, errors: {}, models: {} };
  return store.P[slug];
};
/** The steps walked by one draw: the model of each of these agents, once. */
const draw = (slug: string, names: string[]) => {
  walked = 0;
  const models = names.map((name) => view.sessionModel(slug, { name }));
  return { walked, models };
};

describe("the model of an agent's sessions", () => {
  const names = ["a", "b", "c"];
  const steps = () =>
    names.flatMap((n) => Array.from({ length: 100 }, () => step(n)));

  it("is read once, not at every draw", () => {
    project("local:once", steps());
    expect(draw("local:once", names).walked).toBe(300);
    expect(draw("local:once", names).walked).toBe(0);
  });

  it("is read again for the agent with a new record, and no other", () => {
    const p = project("local:new", steps());
    draw("local:new", names);
    p.items.push(step("b"));
    expect(draw("local:new", names).walked).toBe(101);
  });

  it("follows the session's model when that arrives", () => {
    const p = project("local:late", [step("a", "s1")]);
    expect(draw("local:late", ["a"]).models).toEqual([""]);
    p.sessions.s1 = { model: "claude-sonnet-4-5" };
    expect(draw("local:late", ["a"]).models).toEqual(["claude-sonnet-4-5"]);
  });
});
