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

describe("Artifacts and Tokens & Access fixes (P1.SS2.SH1.T15 batch 2)", () => {
  // biome-ignore lint/suspicious/noExplicitAny: mod files are plain JavaScript
  let artifacts: any;
  // biome-ignore lint/suspicious/noExplicitAny: mod files are plain JavaScript
  let wizard: any;

  beforeAll(async () => {
    resetSharedStore();
    artifacts = await load("artifacts.js");
    wizard = await load("secretwizard.js");
  });

  it("Artifacts preserves the selected plan when switching to Breakdown or Map without naming another plan", () => {
    const list = [
      {
        key: "sd|local:FleetCommand",
        planOf: "FleetCommand",
        hasTree: true,
        h: { machine: null },
      },
      {
        key: "sd|prince-desktop:FleetCommand",
        planOf: "FleetCommand",
        hasTree: true,
        h: { machine: "prince-desktop" },
      },
      {
        key: "rep|no-tree",
        planOf: null,
        hasTree: false,
        hasTasks: false,
        h: { machine: null },
      },
    ];
    // Tab switch with PC plan selected keeps the PC plan instead of jumping back to list[0].
    expect(
      artifacts.pickArtifactSelection(
        list,
        true,
        "sd|prince-desktop:FleetCommand",
      ),
    ).toBe("sd|prince-desktop:FleetCommand");
    // Explicit plan@machine still jumps to the named machine's plan.
    expect(
      artifacts.pickArtifactSelection(
        list,
        "FleetCommand@prince-desktop",
        "sd|local:FleetCommand",
      ),
    ).toBe("sd|prince-desktop:FleetCommand");
    // Switching to Map from an item with no breakdown picks a plan with a breakdown.
    expect(artifacts.pickArtifactSelection(list, true, "rep|no-tree")).toBe(
      "sd|local:FleetCommand",
    );
  });

  it("Artifacts captions spacedock plans as fleetctl plans instead of a report's breakdown file", () => {
    expect(
      artifacts.artifactSourceLabel(
        { id: "FleetCommand", spacedock: true },
        "FleetCommand",
        null,
      ),
    ).toBe("FleetCommand's plan (fleetctl)");
    expect(
      artifacts.artifactSourceLabel(
        { id: "rep-1", spacedock: false },
        "wipEout",
        null,
      ),
    ).toBe("this report's breakdown file");
    expect(
      artifacts.artifactSourceLabel(
        { id: "rep-1", spacedock: false },
        "wipEout",
        { tree: [1] },
      ),
    ).toBe("wipEout's plan, as the dashboard counts it");
  });

  it("Tokens & Access sharing only offers spacedocks on this fleet, cleans up value-file on failure, and reloads on mp.secretsAt", () => {
    const projs = [
      { slug: "local:FleetCommand", name: "FleetCommand", fleet: "local" },
      {
        slug: "prince-desktop:FleetCommand",
        name: "FleetCommand",
        fleet: "prince-desktop",
      },
      { slug: "agent-helper", name: "helper", fleet: "local", loose: true },
      {
        slug: "prince-desktop:wipEout",
        name: "wipEout",
        fleet: "prince-desktop",
      },
    ];
    expect(
      wizard.localShareProjects(projs).map((x: { slug: string }) => x.slug),
    ).toEqual(["local:FleetCommand", "agent-helper"]);

    const wiz = src("secretwizard.js");
    expect(wiz).toContain("await fs.unlink(file).catch(() => {});");
    expect(wiz).toContain('setShared("mp.secretsAt", Date.now());');
    expect(src("workspace.js")).toContain('const sa = shared("mp.secretsAt");');
    expect(src("actions.js")).toContain(
      "const projects = (await listProjects()).filter((p) => isLocalFleet(p?.fleet));",
    );
  });
});
