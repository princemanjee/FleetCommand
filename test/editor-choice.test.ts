// Task P8.SS1.SH1.T32: the owner picks the editor per machine (Neovim, VS Code, Cursor, Trae, Antigravity,
// Notepad++, nano… or a command of their own); terminal editors run in a pane, app editors as their own window.
//   bun test test/editor-choice.test.ts
import { describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import {
  detectEditors,
  guiArgv,
  KNOWN_EDITORS,
  listEditors,
  planEditor,
  runEditorCommand,
} from "../src/editor-choice.ts";
import type { EditorHost } from "../src/editor-find.ts";
import { readFleetSettings } from "../src/fleet-home.ts";
import { joinPath, type Platform } from "../src/paths.ts";
import { runScreenCommand } from "../src/screen-helpers.ts";

const p = { platform: process.platform as Platform };

function fake(
  platform: "windows" | "posix",
  have: Record<string, string>,
  env: Record<string, string> = {},
  where = "this computer",
): EditorHost & { asked: string[][] } {
  const asked: string[][] = [];
  return {
    asked,
    where,
    platform,
    env: async (n) => env[n],
    which: async (names) => {
      asked.push(names);
      return Object.fromEntries(names.map((n) => [n, have[n] ?? null]));
    },
  };
}

const LAD = "C:\\Users\\o\\AppData\\Local";
const winEnv = { LOCALAPPDATA: LAD, ProgramFiles: "C:\\Program Files" };

describe("finding the editors installed", () => {
  it("the catalog names the editors the owner asked for, Neovim first", () => {
    const ids = KNOWN_EDITORS.map((e) => e.id);
    expect(ids[0]).toBe("neovim");
    for (const id of [
      "vscode",
      "cursor",
      "trae",
      "antigravity",
      "nano",
      "notepadpp",
    ])
      expect(ids).toContain(id);
  });

  it("finds app editors in their Windows install folders, off the PATH", async () => {
    const host = fake(
      "windows",
      {
        [`${LAD}\\Programs\\Microsoft VS Code\\bin\\code.cmd`]: "VSC",
        [`${LAD}\\Programs\\Antigravity IDE\\bin\\antigravity-ide.cmd`]: "AG",
        [`${LAD}\\Programs\\Trae\\bin\\trae.cmd`]: "TRAE",
        "C:\\Program Files\\Notepad++\\notepad++.exe": "NPP",
      },
      winEnv,
    );
    const got = await detectEditors(host);
    expect(got).toEqual([
      { id: "vscode", path: "VSC" },
      { id: "trae", path: "TRAE" },
      { id: "antigravity", path: "AG" },
      { id: "notepadpp", path: "NPP" },
    ]);
  });

  it("a `code` on the PATH that is Cursor's shim is not VS Code", async () => {
    const shim = `${LAD}\\Programs\\cursor\\resources\\app\\codeBin\\code.cmd`;
    const got = await detectEditors(
      fake("windows", { code: shim, cursor: "CUR" }, winEnv),
    );
    expect(got).toEqual([{ id: "cursor", path: "CUR" }]);
  });

  it("Notepad++ and Notepad are only looked for on Windows", async () => {
    const host = fake("posix", {
      "notepad++": "/x/npp",
      notepad: "/x/np",
      nano: "/usr/bin/nano",
    });
    expect((await detectEditors(host)).map((e) => e.id)).toEqual(["nano"]);
  });
});

describe("what a machine can use", () => {
  it("this computer: Neovim, the app editors and the terminal editors here", async () => {
    const here = fake("posix", {
      nvim: "/b/nvim",
      code: "/b/code",
      nano: "/b/nano",
    });
    const l = await listEditors("mac", here, null, null);
    expect(l.remote).toBe(false);
    expect(l.editors.map((e) => [e.id, e.kind, e.here])).toEqual([
      ["neovim", "terminal", true],
      ["vscode", "gui", true],
      ["nano", "terminal", true],
    ]);
    expect(l.default).toBe("neovim");
  });

  it("another machine: terminal editors on it, app editors here that reach it over SSH", async () => {
    const here = fake(
      "windows",
      { code: "VSC", "notepad++": "NPP", nano: "HERE-NANO" },
      winEnv,
    );
    const there = fake(
      "posix",
      { nano: "/usr/bin/nano", hx: "/usr/bin/hx" },
      {},
      "herdr-web",
    );
    const l = await listEditors("web", here, there, { id: "nano" });
    expect(l.where).toBe("herdr-web");
    expect(l.editors.map((e) => [e.id, e.path, e.here])).toEqual([
      ["vscode", "VSC", true],
      ["nano", "/usr/bin/nano", false],
      ["helix", "/usr/bin/hx", false],
    ]);
    expect(l.default).toBeNull();
    expect(l.choice).toEqual({ id: "nano" });
  });
});

describe("what opening the Editor tab does", () => {
  const fallback = async () => ({
    name: "vim",
    path: "/usr/bin/vim",
    args: [],
  });
  const base = {
    machine: "web",
    where: "herdr-web",
    remote: true,
    error: undefined,
  };
  const vsc = {
    id: "vscode",
    name: "VS Code",
    kind: "gui" as const,
    path: "VSC",
    args: [],
    here: true,
  };
  const nano = {
    id: "nano",
    name: "nano",
    kind: "terminal" as const,
    path: "/usr/bin/nano",
    args: [],
    here: false,
  };
  const nv = {
    id: "neovim",
    name: "Neovim",
    kind: "terminal" as const,
    path: "nvim",
    args: [],
    here: true,
  };

  it("Neovim stays the default where it is installed", async () => {
    const plan = await planEditor(
      { ...base, editors: [nv, vsc], choice: null, default: "neovim" },
      { ssh: "herdr-web", remoteHome: "/home/u", fallback },
    );
    expect(plan).toEqual({ action: "neovim", name: "Neovim", chosen: false });
  });

  it("without Neovim and no pick, the plain search on the machine", async () => {
    const plan = await planEditor(
      { ...base, editors: [vsc], choice: null, default: null },
      { ssh: "herdr-web", remoteHome: null, fallback },
    );
    expect(plan).toMatchObject({
      action: "terminal",
      argv: ["/usr/bin/vim"],
      chosen: false,
    });
  });

  it("a terminal editor runs on the machine; an app editor opens it over Remote-SSH", async () => {
    const l = { ...base, editors: [nv, vsc, nano], default: "neovim" };
    expect(
      await planEditor(
        { ...l, choice: { id: "nano" } },
        { ssh: "herdr-web", remoteHome: "/home/u", fallback },
      ),
    ).toEqual({
      action: "terminal",
      name: "nano",
      argv: ["/usr/bin/nano"],
      chosen: true,
    });
    expect(
      await planEditor(
        { ...l, choice: { id: "vscode" } },
        { ssh: "herdr-web", remoteHome: "/home/u", fallback },
      ),
    ).toEqual({
      action: "gui",
      name: "VS Code",
      argv: ["VSC", "--remote", "ssh-remote+herdr-web", "/home/u"],
      chosen: true,
    });
  });

  it("an app editor on this computer opens as is", async () => {
    const plan = await planEditor(
      {
        ...base,
        remote: false,
        editors: [vsc],
        choice: { id: "vscode" },
        default: null,
      },
      { ssh: null, remoteHome: null, fallback },
    );
    expect(plan).toMatchObject({ action: "gui", argv: ["VSC"] });
  });

  it("a pick that is not installed, or cannot reach the machine, says so", async () => {
    const gone = await planEditor(
      { ...base, editors: [nv], choice: { id: "cursor" }, default: "neovim" },
      { ssh: "h", remoteHome: null, fallback },
    );
    expect(gone.action).toBe("none");
    expect(gone.action === "none" && gone.message).toContain(
      "Cursor is chosen for web but was not found on this computer",
    );
    expect(
      guiArgv({ id: "notepadpp", path: "NPP", args: [] }, "h", "/home/u"),
    ).toBeNull();
    expect(
      guiArgv({ id: "zed", path: "zed", args: [] }, "u@h", "/home/u"),
    ).toEqual(["zed", "ssh://u@h/home/u"]);
  });

  it("a command of the owner's own runs as they said", async () => {
    const l = { ...base, editors: [], default: null };
    expect(
      await planEditor(
        { ...l, choice: { command: "micro -softwrap true", kind: "terminal" } },
        { ssh: "h", remoteHome: null, fallback },
      ),
    ).toMatchObject({
      action: "terminal",
      argv: ["micro", "-softwrap", "true"],
    });
    expect(
      await planEditor(
        { ...l, choice: { command: '"C:\\Tools\\My Ed.exe" -n', kind: "gui" } },
        { ssh: null, remoteHome: null, fallback },
      ),
    ).toMatchObject({ action: "gui", argv: ["C:\\Tools\\My Ed.exe", "-n"] });
  });
});

describe("fleetctl screen editor", () => {
  it("set, list, open and reset, saved per machine in settings.json", async () => {
    const home = mkdtempSync(joinPath(p, tmpdir(), "ed-choice-"));
    try {
      const out: string[] = [];
      const err: string[] = [];
      const launched: string[][] = [];
      const here = fake("posix", { nvim: "/b/nvim", code: "/b/code" });
      const deps = {
        out: (l: string) => out.push(l),
        err: (l: string) => err.push(l),
        home: { home, env: { FLEET_HOME: home } },
        here,
        remote: () =>
          fake(
            "posix",
            { nano: "/usr/bin/nano" },
            { HOME: "/home/u" },
            "herdr-web",
          ),
        launch: async (a: string[]) => {
          launched.push(a);
          return null;
        },
      };
      expect(await runEditorCommand(["set", "web", "vscode"], deps)).toBe(0);
      expect(
        await runEditorCommand(
          ["set", "mac", "--command", "subl -w", "--gui"],
          deps,
        ),
      ).toBe(0);
      const s = readFleetSettings(home);
      expect(s?.editors).toEqual({
        web: { id: "vscode" },
        mac: { command: "subl -w", kind: "gui" },
      });

      out.length = 0;
      expect(
        await runEditorCommand(["open", "web", "--ssh", "herdr-web"], deps),
      ).toBe(0);
      expect(JSON.parse(out[0] as string)).toMatchObject({
        action: "gui",
        name: "VS Code",
        launched: true,
      });
      expect(launched).toEqual([
        ["/b/code", "--remote", "ssh-remote+herdr-web", "/home/u"],
      ]);

      out.length = 0;
      expect(await runEditorCommand(["reset", "web"], deps)).toBe(0);
      expect(
        await runEditorCommand(
          ["open", "web", "--ssh", "herdr-web", "--dry-run"],
          deps,
        ),
      ).toBe(0);
      expect(JSON.parse(out[1] as string)).toMatchObject({
        action: "neovim",
        chosen: false,
      });
      expect(launched.length).toBe(1);

      expect(await runEditorCommand(["set", "web", "emacsish"], deps)).toBe(1);
      expect(err.join("\n")).toContain("unknown editor: emacsish");
      expect(
        readFileSync(joinPath(p, home, "settings.json"), "utf8"),
      ).not.toContain("emacsish");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("is reached through fleetctl screen", async () => {
    const err: string[] = [];
    expect(
      await runScreenCommand(
        ["editor"],
        () => {},
        (l) => err.push(l),
      ),
    ).toBe(1);
    expect(err.join("\n")).toContain("fleetctl screen editor list");
  });
});
