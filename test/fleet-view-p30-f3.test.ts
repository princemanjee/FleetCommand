// Plan task P30.SS2.SH4.T3 (ticket F3): page names with a hyphen open, an unknown name says so, the agent builder opens
// (also with no project picked, and before the project's folder is known) and the pages carry no "driver:" test line.
import { beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  notifyCalls,
  resetSharedStore,
  sharedStore,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const file = (f: string) =>
  joinPath(p, import.meta.dir, "..", "mods", "fleet-view", f);
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;
const load = (f: string): Promise<Mod> => import(pathToFileURL(file(f)).href);

let palette: Mod;
let M: Mod;
let B: Mod;
beforeAll(async () => {
  palette = await load("palette.js");
  M = await load("templatesmodel.js");
  B = await load("builderview.js");
});
beforeEach(() => {
  resetSharedStore();
  notifyCalls.length = 0;
});

const kind = () => (sharedStore.get("mp.view") as { kind?: string })?.kind;

describe("a page name (go:<name>)", () => {
  it("opens a page whose name has a hyphen", () => {
    for (const name of ["tasks-page", "projects-page"]) {
      palette.runCommand(`go:${name}`);
      expect(kind()).toBe(name);
    }
    palette.runCommand("go:limits@any");
    expect(kind()).toBe("limits");
  });

  it("says in words that there is no such page, and sets no page", () => {
    sharedStore.set("mp.view", { kind: "dashboard" });
    palette.runCommand("go:engine-room");
    expect(kind()).toBe("dashboard");
    expect(notifyCalls.map((n) => `${n.title}: ${n.body}`)).toEqual([
      'No such page: "engine-room". Ctrl+K lists them.',
    ]);
  });

  it("says so for a command nobody has", () => {
    palette.runCommand("engine-bay");
    expect(notifyCalls.map((n) => `${n.title}: ${n.body}`)).toEqual([
      'No such command: "engine-bay". Ctrl+K lists them.',
    ]);
  });

  it("knows every page the workspace draws", () => {
    const src = readFileSync(file("workspace.js"), "utf8");
    const drawn = [...src.matchAll(/v\.kind === "([a-z-]+)"\) body =/g)]
      .map((m) => m[1] as string)
      .filter((k) => k !== "vm");
    expect(drawn.length).toBeGreaterThan(15);
    for (const k of drawn) {
      palette.runCommand(`go:${k}`);
      expect(kind()).toBe(k);
    }
  });
});

describe("every key binding names a command there is", () => {
  it("answers no key of keys.json with 'no such command'", () => {
    const keys = readFileSync(file("keys.json"), "utf8");
    const names = new Set(
      [...keys.matchAll(/"fleet-view\.([a-z0-9-]+)"/g)].map(
        (m) => m[1] as string,
      ),
    );
    expect(names.size).toBeGreaterThan(10);
    for (const c of names) palette.runCommand(c);
    const said = notifyCalls.map((n) => String(n.title));
    expect(said.filter((t) => t.startsWith("No such"))).toEqual([]);
  });
});

describe("Agents > Templates with no project picked", () => {
  const list = [
    { slug: "herdr-x", loose: true },
    { slug: "far", local: false },
    { slug: "near", local: true },
  ];
  it("shows the picked project, else the first one here, else one elsewhere", () => {
    expect(M.projectFor("far", list)).toBe("far");
    expect(M.projectFor(null, list)).toBe("near");
    expect(M.projectFor(null, list.slice(0, 2))).toBe("far");
    expect(M.projectFor(null, [list[0]])).toBe(null);
  });
});

describe("the agent builder", () => {
  it("is open at once when asked for by command, before the project's folder is known", async () => {
    B.closeBuilder();
    const done = B.devBuilder("new");
    for (let i = 0; i < 20 && !B.builderOpen(); i++) await Bun.sleep(5);
    expect(B.builderOpen()).toBe(true);
    B.setBuilderContext({ root: "/made-up", rows: [] });
    await done;
    B.closeBuilder();
  });

  it('has no "driver:" or "heard" line for testing on either page', () => {
    for (const f of ["templatesview.js", "builderview.js"]) {
      const src = readFileSync(file(f), "utf8");
      expect(src).not.toContain("driver:");
      expect(src).not.toContain("S.dev");
    }
  });
});
