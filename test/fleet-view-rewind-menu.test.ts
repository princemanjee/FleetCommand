// Task P21.SS3.SH1.T2: the Chat tab's message menu forks and rewinds. Each message of a Task that has run
// gets Fork from here, Rewind to here and Rewind to here with the Berth; each runs the fleetctl command
// with the message's time, which fleetctl turns into the agent's last reply at or before it.
import { describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
const mod = async (f: string) =>
  // biome-ignore lint/suspicious/noExplicitAny: the mod is plain JS
  (await import(pathToFileURL(joinPath(p, modDir, f)).href)) as any;

const TS = "2026-12-19T10:15:00.000Z";
const project = { slug: "dock", path: "/w/dock", kind: "real", fleet: "local" };
const task = {
  id: "P1.T2",
  worktree: { branch: "fleet/cmd/P1.T2" },
  agent: "cmd",
};

describe("Chat tab: Fork from here, Rewind to here (P21.SS3.SH1.T2)", () => {
  it("a message of a Task that has run offers fork, rewind and rewind with the Berth", async () => {
    const { messageActions } = await mod("taskpanel.js");
    const { buildEngineArgs, isEngineProject } = await mod("lib.js");
    expect(isEngineProject(project)).toBe(true);
    const acts = messageActions(project, task, TS);
    expect(acts.map((a: { label: string }) => a.label)).toEqual([
      "Fork from here",
      "Rewind to here",
      "Rewind to here, Berth too",
    ]);
    const argv = acts.map((a: { argv: string[]; options: object }) =>
      buildEngineArgs(a.argv, a.options).join(" "),
    );
    expect(argv).toEqual([
      `fork P1.T2 --repo /w/dock --at ${TS}`,
      `rewind P1.T2 --repo /w/dock --to ${TS}`,
      `rewind P1.T2 --repo /w/dock --to ${TS} --berth`,
    ]);
    // Both rewinds ask for a second click; fork does not.
    expect(acts.map((a: { confirm?: string }) => Boolean(a.confirm))).toEqual([
      false,
      true,
      true,
    ]);
  });

  it("no menu without a time, or on a Task that never ran", async () => {
    const { messageActions } = await mod("taskpanel.js");
    expect(messageActions(project, task, undefined)).toEqual([]);
    expect(messageActions(project, { id: "P1.T3" }, TS)).toEqual([]);
  });

  it("every message row carries the menu", async () => {
    const src = await Bun.file(joinPath(p, modDir, "taskpanel.js")).text();
    expect(src).toContain(".child(menuOf(it, i) ?? div().w(0));");
    expect(src).toContain(
      "chatTab(host, t, p, x, events, (it, i) => messageMenu(host, t, p, x, key, it, i, dropdown))",
    );
    expect(
      await Bun.file(joinPath(p, modDir, "icons", "rewind.svg")).exists(),
    ).toBe(true);
  });
});
