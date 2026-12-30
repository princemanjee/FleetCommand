// Task P8.SS1.SH1.T32: the Editor tab opens the editor picked for the machine in Settings.
//   bun test test/fleet-view-t32-editor.test.ts
import { beforeEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  resetHcHandler,
  resetReadTextFileHandler,
  resetSharedStore,
  setExecHandler,
  setHcHandler,
  setReadTextFileHandler,
  sharedStore,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
const load = (f: string): Promise<any> =>
  import(pathToFileURL(joinPath(p, modDir, f)).href);
const src = (f: string) => readFileSync(joinPath(p, modDir, f), "utf8");

let calls: string[][] = [];
let hcCalls: string[][] = [];
let editors: Record<string, unknown> = {};
let plan: Record<string, unknown> = {};

beforeEach(() => {
  resetSharedStore();
  calls = [];
  hcCalls = [];
  setExecHandler(async (_cmd, args) => {
    const a = args ?? [];
    calls.push(a);
    const i = a.indexOf("editor");
    if (a[i - 1] === "screen" && a[i + 1] === "open")
      return { code: 0, stdout: JSON.stringify(plan), stderr: "" };
    if (a[i - 1] === "screen" && a[i + 1] === "set")
      return {
        code: 0,
        stdout: JSON.stringify({ machine: a[i + 2], choice: { id: a[i + 3] } }),
        stderr: "",
      };
    if (a[i - 1] === "screen" && a[i + 1] === "list")
      return {
        code: 0,
        stdout: JSON.stringify({
          machine: a[i + 2],
          where: "herdr-web",
          remote: true,
          choice: null,
          default: "neovim",
          editors: [
            { id: "neovim", name: "Neovim", kind: "terminal", here: true },
            { id: "vscode", name: "VS Code", kind: "gui", here: true },
          ],
        }),
        stderr: "",
      };
    return { code: 1, stdout: "", stderr: "not here" };
  });
  setReadTextFileHandler(async (path: string) =>
    String(path).replace(/\\/g, "/").endsWith("/settings.json")
      ? JSON.stringify({ schema_version: 1, fleet_name: "f", editors })
      : null,
  );
  setHcHandler(async (args) => {
    hcCalls.push(args);
    if (args[0] === "run")
      return { code: 0, stdout: JSON.stringify({ address: "T1" }), stderr: "" };
    if (args[0] === "machine")
      return { code: 0, stdout: '{"machines":[]}', stderr: "" };
    return { code: 1, stdout: "", stderr: "" };
  });
});

const openCalls = () =>
  calls.filter((a) => a.includes("editor") && a.includes("open"));

describe("the Editor tab follows the pick", () => {
  it("an app editor is started by fleetctl once, and again only on Open Again", async () => {
    editors = { web: { id: "vscode" } };
    plan = {
      action: "gui",
      name: "VS Code",
      argv: ["code"],
      launched: true,
      chosen: true,
      where: "herdr-web",
    };
    const ed = await load("editor.js");
    await ed.openEditor("web");
    const o = openCalls();
    expect(o.length).toBe(1);
    expect(o[0]?.slice(o[0].indexOf("screen"))).toEqual([
      "screen",
      "editor",
      "open",
      "web",
      "--ssh",
      "herdr-web",
    ]);
    expect(sharedStore.get("mp.vmterm")).toMatchObject({
      vm: "web",
      state: "gui",
      plain: "VS Code",
    });
    await ed.openEditor("web");
    expect(openCalls().length).toBe(1);
    await ed.openEditor("web", { again: true });
    expect(openCalls().length).toBe(2);
    resetReadTextFileHandler();
    resetHcHandler();
  });

  it("a terminal editor runs in the pane on the machine, over SSH", async () => {
    editors = { db: { id: "nano" } };
    plan = {
      action: "terminal",
      name: "nano",
      argv: ["/usr/bin/nano"],
      chosen: true,
      where: "herdr-db",
    };
    const ed = await load("editor.js");
    await ed.openEditor("db");
    const run = hcCalls.find(
      (a) => a[0] === "run" && a.includes("/usr/bin/nano"),
    );
    expect(run?.slice(-4)).toEqual(["ssh", "-t", "herdr-db", "/usr/bin/nano"]);
    expect(sharedStore.get("mp.vmterm")).toMatchObject({
      vm: "db",
      state: "live",
      plain: "nano",
    });
  });

  it("a pick that cannot be opened says why and offers Change Editor", async () => {
    editors = { qa: { id: "cursor" } };
    plan = {
      action: "none",
      message: "Cursor is chosen for qa but was not found on this computer.",
      chosen: true,
    };
    const ed = await load("editor.js");
    await ed.openEditor("qa");
    expect(sharedStore.get("mp.vmterm")).toMatchObject({
      state: "error",
      pick: true,
      err: plan.message,
    });
    expect(src("toolbar.js")).toContain('"mp-ed-change", "Change Editor"');
  });

  it("with no pick, the Neovim default runs as before: fleetctl is not asked", async () => {
    editors = {};
    const ed = await load("editor.js");
    await ed.openEditor("plain").catch(() => {});
    expect(openCalls().length).toBe(0);
  });
});

describe("Settings › Editor", () => {
  it("lists each machine's editors and saves a pick with fleetctl", async () => {
    const pick = await load("editorpick.js");
    expect(pick.editorLogin({ name: "web" })).toBe("herdr-web");
    expect(
      pick.editorLogin({ name: "pc", here: true, local: true }),
    ).toBeNull();
    expect(
      pick.editorLogin({
        name: "mac",
        herdr: true,
        user: "o",
        host: "mac.local",
      }),
    ).toBe("o@mac.local");
    expect(pick.choiceKey(null)).toBe("auto");
    expect(pick.choiceKey({ command: "x", kind: "gui" })).toBe("custom");
    const l = await pick.loadEditorList({ name: "web" });
    expect(l.editors.map((e: { id: string }) => e.id)).toEqual([
      "neovim",
      "vscode",
    ]);
    expect(await pick.chooseEditor("web", "vscode")).toBe(true);
    const set = calls.find((a) => a.includes("set"));
    expect(set?.slice(set.indexOf("screen"))).toEqual([
      "screen",
      "editor",
      "set",
      "web",
      "vscode",
    ]);
    expect(
      (
        sharedStore.get("mp.editorLists") as Record<
          string,
          { choice?: unknown }
        >
      )?.web?.choice,
    ).toEqual({
      id: "vscode",
    });
    const secrets = await load("secrets.js");
    expect(() =>
      secrets.settingsView(
        { machines: [{ name: "web" }], metaRow: () => null },
        {},
      ),
    ).not.toThrow();
  });

  // Task P8.SS1.SH1.T35 (owner, 2026-11-27): Notepad++ shows "Coming soon" and cannot be picked.
  it("shows Notepad++ as Coming soon and does not let it be picked", async () => {
    const pick = await load("editorpick.js");
    expect(pick.comingSoon("notepadpp")).toBe(true);
    for (const id of ["neovim", "vscode", "cursor", "trae", "nano", "auto"])
      expect(pick.comingSoon(id)).toBe(false);
    const code = src("editorpick.js");
    const soon = code.slice(
      code.indexOf("const soon ="),
      code.indexOf("const row ="),
    );
    expect(soon).toContain("Coming soon");
    expect(soon).not.toContain("on_click");
    expect(soon).not.toContain("cursor_pointer");
    expect(code).toContain("comingSoon(e.id) ? soon(");
    expect(() =>
      pick.editorsCard(
        { machines: [{ name: "windows", here: true, local: true }] },
        {},
      ),
    ).not.toThrow();
  });
});

// Task P30.SS2.SH6.T2: a row from the live store carries no SSH login, and every machine was "this computer".
describe("Settings › Editor: rows without a login (task P30.SS2.SH6.T2)", () => {
  const live = (name: string) => ({ name, host: name, user: "", herdr: true });

  it("takes the login from the terminal core and lists that machine's editors", async () => {
    setHcHandler(async (args) => ({
      code: 0,
      stdout:
        args[0] === "machine"
          ? '{"machines":[{"name":"mac","target":"o@mac.local"}]}'
          : "",
      stderr: "",
    }));
    const pick = await load("editorpick.js");
    await pick.loadEditorList(live("mac"), true);
    const list = calls.find((a) => a.includes("list") && a.includes("mac"));
    expect(list?.slice(list.indexOf("--ssh"))).toEqual([
      "--ssh",
      "o@mac.local",
    ]);
  });

  it("takes no relay command for an SSH login", async () => {
    setHcHandler(async () => ({
      code: 0,
      stdout:
        '{"machines":[{"name":"box","target":"env A=1 sh -c"},{"name":"c1","target":"o@c1","via":"mac"}]}',
      stderr: "",
    }));
    const pick = await load("editorpick.js");
    for (const name of ["box", "c1"])
      expect((await pick.loadEditorList(live(name), true)).noLogin).toBe(true);
  });

  it("never lists this computer's editors for another machine with no login", async () => {
    const pick = await load("editorpick.js");
    const l = await pick.loadEditorList(live("box"), true);
    expect(l.noLogin).toBe(true);
    expect(calls.some((a) => a.includes("list"))).toBe(false);
  });

  it("still lists this computer for this computer", async () => {
    const pick = await load("editorpick.js");
    await pick.loadEditorList({ ...live("pc"), here: true, local: true }, true);
    const list = calls.find((a) => a.includes("list") && a.includes("pc"));
    expect(list).toBeDefined();
    expect(list).not.toContain("--ssh");
  });
});

// P31.SS1.SH1.T12: "Look again" wore the open ring that stands for waiting, and read as two reads that never ended.
describe("Settings › Editor: no waiting sign on a row that is read (P31.SS1.SH1.T12)", () => {
  it("draws Look again with no waiting sign", () => {
    const code = src("editorpick.js");
    expect(code).toContain('"Look again"');
    expect(code).not.toContain('"loader"');
  });
});
