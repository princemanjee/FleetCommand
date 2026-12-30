// Task P31.SS1.SH1.T19: a question about a refused step names the step, shows the refused lines, and names the
// terminal to open (also on another machine); where a question of the First Mate's covers the same refusal, the
// automatic one is not listed.
import { describe, expect, test } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: testing a plain JS mod
type Mod = any;
const p = { platform: process.platform as Platform };
const url = pathToFileURL(
  joinPath(p, import.meta.dir, "..", "mods", "fleet-view", "decisions.js"),
).href;
const load = (): Promise<Mod> => import(url);

const auto = (address: string, id = "P1.SS1.SH1.T5.D1") => ({
  id,
  origin: "P1.SS1.SH1.T5",
  prompt:
    "The safety check refused the last step of cmd-T5 on P1.SS1.SH1.T5, so nothing is typed to it automatically.",
  reasons:
    "A typed line would look like your own words and could be taken as leave to go on. It says: Permission for this action was denied. Command: rm -rf build",
  options: ["I will look at its terminal and tell it what to do", "Leave it waiting"],
  state: "open",
  source: `held-back:cmd-T5:${address}:abcd1234abcd1234`,
});
const bearings = (...holds: object[]) => ({
  decisions: [{ spacedock: "demo", path: "/x", holds }],
});

describe("refused step question", () => {
  test("names the step, shows the refused lines and the terminal", async () => {
    const m = await load();
    const [g] = m.bearingsToRaw(bearings(auto("pc/12")));
    const it = g.items[0];
    expect(it.refused.agent).toBe("cmd-T5");
    expect(it.refused.address).toBe("pc/12");
    expect(it.refused.remote).toBe(true);
    expect(it.refused.lines).toBe(
      "Permission for this action was denied. Command: rm -rf build",
    );
    expect(it.refused.wanted).toContain("cmd-T5 wanted to take a step");
  });

  test("a local terminal is not remote", async () => {
    const m = await load();
    const [g] = m.bearingsToRaw(bearings(auto("term-3")));
    expect(g.items[0].refused.remote).toBe(false);
  });

  test("a plain question has no refused view", async () => {
    const m = await load();
    const [g] = m.bearingsToRaw(
      bearings({ id: "P1.D1", prompt: "Which?", options: ["a", "b"], state: "open" }),
    );
    expect(g.items[0].refused).toBeNull();
  });

  test("the First Mate's own question about the same task closes the automatic one", async () => {
    const m = await load();
    const own = {
      id: "P1.SS1.SH1.T5.D2",
      origin: "P1.SS1.SH1.T5",
      prompt: "Shall cmd-T5 retry the refused step?",
      options: ["yes", "no"],
      state: "open",
    };
    const [g] = m.bearingsToRaw(bearings(auto("pc/12"), own));
    expect(g.items.map((i: { key: string }) => i.key)).toEqual([own.id]);
  });
});
