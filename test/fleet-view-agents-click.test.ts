// Task P10.SS1.SH1.T232: clicking Agents opened the New Loose Agent dialog (when no agent was known yet)
// instead of the list of agents. Only the "New loose agent" / "Add an agent" buttons open that dialog.
import { beforeEach, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  openOverlayCalls,
  resetSharedStore,
  sharedStore,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
const load = (f: string): Promise<any> =>
  import(pathToFileURL(joinPath(p, modDir, f)).href);

describe("clicking Agents", () => {
  beforeEach(() => {
    resetSharedStore();
    openOverlayCalls.length = 0;
  });

  it("shows the agents list, never the New Loose Agent dialog", async () => {
    const sidebar = await load("sidebar.js");
    await sidebar.openMode("agents");
    expect(openOverlayCalls).toEqual([]);
    // The Agents section shows: its Templates page, whose mode is Agents (a reveal alone left the page unchanged).
    const v = sharedStore.get("mp.view") as { kind?: string } | undefined;
    expect(v?.kind).toBe("templates");
    const tb = await load("toolbar.js");
    expect(tb.modeOf(v)).toBe("agents");
  });

  it("still opens the dialog from its own button", async () => {
    const form = await load("form.js");
    form.openForm("loose-agent", {});
    expect(openOverlayCalls.length).toBe(1);
  });
});
