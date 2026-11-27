// Task P8.SS1.SH1.T10, seen in the owner's window:
// (1) Delete project (on a scratch spacedock) moved him to another space: after deleting, the page selected the
//     first spacedock left, and selecting a spacedock opens its space.
// (2) A spacedock's Overview "Today" card said "4 needs you" for asks that were all answered, while the
//     "Needs you" tile (the Mailbox's count) said 0.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { resetSharedStore, runCalls, sharedStore } from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
const mod = async (f: string) =>
  // biome-ignore lint/suspicious/noExplicitAny: the mod is plain JS
  (await import(pathToFileURL(joinPath(p, modDir, f)).href)) as any;

beforeEach(() => {
  resetSharedStore();
  runCalls.length = 0;
});
afterEach(() => resetSharedStore());

describe("Delete project leaves him on his space (T10)", () => {
  it("selectProject with keepSpace shows the page and sends no window command", async () => {
    const lib = await mod("lib.js");
    lib.selectProject("local:alpha", "overview", { keepSpace: true });
    await new Promise((r) => setTimeout(r, 20));
    expect(sharedStore.get("mp.project")).toBe("local:alpha");
    expect(sharedStore.get("mp.view")).toEqual({
      kind: "project",
      slug: "local:alpha",
      tab: "overview",
    });
    expect(runCalls.filter((c) => /space\./.test(JSON.stringify(c)))).toEqual(
      [],
    );
  });

  it("every delete path picks the next page with keepSpace", async () => {
    for (const f of ["toolbar.js", "actions.js", "workspace.js"]) {
      const src = await Bun.file(joinPath(p, modDir, f)).text();
      const picks = src.match(/selectProject\(rest\[0\][^;]*;/g) ?? [];
      expect(picks.length).toBeGreaterThan(0);
      for (const s of picks) expect(s).toContain("{ keepSpace: true }");
    }
  });
});

describe("Overview 'Today' counts only what still waits on you (T10)", () => {
  // Ledger records as the screens read them (lib.js mapLedgerEvent), oldest first.
  const ledger = [
    {
      id: "a",
      ts: "2026-11-27T07:03:00Z",
      kind: "approval.ask",
      actor: "t10-bot",
      data: { from: "t10-bot", to: "admiral", prompt: "ask A" },
    },
    {
      id: "b",
      ts: "2026-11-27T07:03:30Z",
      kind: "approval.ask",
      actor: "t10-bot",
      data: { from: "t10-bot", to: "admiral", prompt: "ask B" },
    },
    {
      id: "c",
      ts: "2026-11-27T07:04:00Z",
      kind: "message.say",
      actor: "bot2",
      data: { from: "bot2", to: "admiral", text: "question?" },
    },
    {
      id: "d",
      ts: "2026-11-27T07:05:00Z",
      kind: "approval.decide",
      actor: "admiral",
      data: { request: "b", decision: "approved", by: "admiral" },
    },
    {
      id: "e",
      ts: "2026-11-27T07:06:00Z",
      kind: "message.say",
      actor: "admiral",
      data: { from: "admiral", to: "bot2", text: "yes" },
    },
  ];

  it("an approval is answered by its own decision, a message by a later reply", async () => {
    const lib = await mod("lib.js");
    const counts = await mod("counts.js");
    const ev = lib.mapLedgerEvents(ledger);
    const open = ev.filter(
      (e: { to: string }, i: number) =>
        e.to === "ty" && !counts.answeredLater(ev, i),
    );
    expect(open.map((e: { text: string }) => e.text)).toEqual(["ask A"]);
  });

  it("all answered: nothing waits", async () => {
    const lib = await mod("lib.js");
    const counts = await mod("counts.js");
    const ev = lib.mapLedgerEvents([
      ...ledger,
      {
        id: "f",
        ts: "2026-11-27T07:07:00Z",
        kind: "approval.decide",
        actor: "admiral",
        data: { request: "a", decision: "rejected", by: "admiral" },
      },
    ]);
    expect(
      ev.filter(
        (e: { to: string }, i: number) =>
          e.to === "ty" && !counts.answeredLater(ev, i),
      ),
    ).toEqual([]);
  });

  it("the Today card and the Mailbox use the same rule", async () => {
    for (const f of ["workspace.js", "mailbox.js"]) {
      const src = await Bun.file(joinPath(p, modDir, f)).text();
      expect(src).toContain("answeredLater(");
    }
  });
});

// (3) Dropping a ship on the Mothball Yard asked "Stop <agent>?" and said "Its terminal is closed.", which reads
//     as if it already was; the question means stopping will close it.
describe("Map Stop question says what Stop does (T10)", () => {
  it("both Stop questions say stopping closes the terminal", async () => {
    const src = await Bun.file(joinPath(p, modDir, "mapview.js")).text();
    expect(src).not.toContain("Its terminal is closed.");
    expect(src.match(/Stopping closes its terminal\./g)?.length).toBe(2);
  });
});
