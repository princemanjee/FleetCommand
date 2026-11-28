// P1.SS2.SH1.T15: Mac Mailbox, Clipboard, Artifacts and Tokens & Access screen fixes.
import { afterEach, beforeAll, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { resetSharedStore, setHomes } from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
const src = (f: string) => readFileSync(joinPath(p, modDir, f), "utf8");
// biome-ignore lint/suspicious/noExplicitAny: mod files are plain JavaScript
const load = (f: string): Promise<any> =>
  import(pathToFileURL(joinPath(p, modDir, f)).href);

describe("Mac fleetHome, Mailbox and Clipboard fixes (P1.SS2.SH1.T15 batch 1)", () => {
  // biome-ignore lint/suspicious/noExplicitAny: mod files are plain JavaScript
  let lib: any;
  // biome-ignore lint/suspicious/noExplicitAny: mod files are plain JavaScript
  let mailbox: any;

  beforeAll(async () => {
    resetSharedStore();
    lib = await load("lib.js");
    mailbox = await load("mailbox.js");
  });

  afterEach(() => {
    setHomes({ home: null });
  });

  it("defaultFleetHome derives macOS and Windows paths from home() when platform is absent (Herdr runtime has no process)", () => {
    setHomes({ home: "/Users/someone" });
    expect(lib.defaultFleetHome("")).toBe(
      "/Users/someone/Library/Application Support/FleetCommand",
    );
    expect(lib.defaultFleetHome("linux")).toBe(
      "/Users/someone/.local/share/fleetcommand",
    );
    setHomes({ home: "C:\\Users\\someone" });
    expect(lib.defaultFleetHome("")).toBe(
      "C:/Users/someone/AppData/Local/FleetCommand",
    );
  });

  it("Mailbox labels items from another machine so Mac and PC copies of one project stay distinct", () => {
    expect(
      mailbox.mailboxProjectLabel(
        { name: "FleetCommand", fleet: "local", local: true },
        "local:FleetCommand",
      ),
    ).toBe("FleetCommand");
    expect(
      mailbox.mailboxProjectLabel(
        {
          name: "FleetCommand",
          fleet: "prince-desktop",
          fleetLabel: "prince-desktop",
          local: false,
        },
        "prince-desktop:FleetCommand",
      ),
    ).toBe("FleetCommand · prince-desktop");
    expect(
      mailbox.mailboxProjectLabel(
        { name: "helper", loose: true, fleet: "local", local: true },
        "agent-helper",
      ),
    ).toBe("loose");
  });

  it("Mailbox sorts dated items newest first and keeps undated items after them", () => {
    const list = [
      { id: "undated", ts: undefined },
      { id: "older", ts: "2026-11-26T10:00:00Z" },
      { id: "newer", ts: "2026-11-28T01:00:00Z" },
      { id: "nullts", ts: null },
    ];
    list.sort(mailbox.compareMailboxItems);
    expect(list.slice(0, 2).map((x) => x.id)).toEqual(["newer", "older"]);
    expect(new Set(list.slice(2).map((x) => x.id))).toEqual(
      new Set(["undated", "nullts"]),
    );
  });

  it("Mailbox and Clipboard prime fleetHome before reading their files, and Workspace reloads on mp.clipsAt", () => {
    expect(src("mailbox.js")).toContain("await primeFleetHome();");
    expect(src("clipboard.js")).toContain("await primeFleetHome();");
    const ws = src("workspace.js");
    expect(ws).toContain('const ca = shared("mp.clipsAt");');
    expect(ws).toContain('if (v.kind === "clipboard") this.reload(cx);');
  });
});
