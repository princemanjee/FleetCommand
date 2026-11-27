// Task P8.SS1.SH1.T10, seen in the owner's window after T32: an app editor (Notepad++) opened an empty window, and
// the Editor's path bar kept an oil-ssh path left by an earlier Neovim. Now the app editor opens the selected
// spacedock's folder (or the path typed in the bar), and the bar shows what it opened.
import { describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { openTarget, runEditorCommand } from "../src/editor-choice.ts";
import type { EditorHost } from "../src/editor-find.ts";
import { joinPath, type Platform } from "../src/paths.ts";

const p = { platform: process.platform as Platform };
const fake = (
  have: Record<string, string>,
  env: Record<string, string> = {},
  where = "this computer",
  platform: "windows" | "posix" = "posix",
): EditorHost => ({
  where,
  platform,
  env: async (n) => env[n],
  which: async (names) =>
    Object.fromEntries(names.map((n) => [n, have[n] ?? null])),
});

describe("what an app editor opens (T10)", () => {
  it("a folder or a file; Notepad++ opens a folder as its workspace; Notepad files only", () => {
    expect(openTarget("vscode", "/w/app", true)).toEqual(["/w/app"]);
    expect(openTarget("cursor", "/w/app/a.ts", false)).toEqual(["/w/app/a.ts"]);
    expect(openTarget("notepadpp", "/w/app", true)).toEqual([
      "-openFoldersAsWorkspace",
      "/w/app",
    ]);
    expect(openTarget("notepadpp", "/w/app/a.txt", false)).toEqual([
      "/w/app/a.txt",
    ]);
    expect(openTarget("notepad", "/w/app", true)).toEqual([]);
    expect(openTarget(null, "/w/app", true)).toEqual(["/w/app"]);
  });

  it("`screen editor open --path` gives the app the folder here, and Remote-SSH the folder there", async () => {
    const home = mkdtempSync(joinPath(p, tmpdir(), "ed-path-"));
    const dir = mkdtempSync(joinPath(p, tmpdir(), "ed-sd-"));
    const file = joinPath(p, dir, "notes.txt");
    writeFileSync(file, "x");
    const out: string[] = [];
    const launched: string[][] = [];
    const deps = {
      out: (l: string) => out.push(l),
      err: () => {},
      home: { home, env: { FLEET_HOME: home } },
      here: fake(
        { code: "/b/code", "notepad++": "/b/notepad++" },
        {},
        "this computer",
        "windows",
      ),
      remote: () => fake({}, { HOME: "/home/u" }, "herdr-web"),
      launch: async (a: string[]) => {
        launched.push(a);
        return null;
      },
    };
    await runEditorCommand(["set", "pc", "notepadpp"], deps);
    await runEditorCommand(["open", "pc", "--path", dir], deps);
    await runEditorCommand(["open", "pc", "--path", file], deps);
    await runEditorCommand(["set", "web", "vscode"], deps);
    await runEditorCommand(
      ["open", "web", "--ssh", "herdr-web", "--path", "/srv/app"],
      deps,
    );
    expect(launched).toEqual([
      ["/b/notepad++", "-openFoldersAsWorkspace", dir],
      ["/b/notepad++", file],
      ["/b/code", "--remote", "ssh-remote+herdr-web", "/srv/app"],
    ]);
  });
});

describe("FleetView passes the folder and shows it in the path bar (T10)", () => {
  const src = readFileSync(
    joinPath(p, import.meta.dir, "..", "mods", "fleet-view", "editor.js"),
    "utf8",
  );
  it("opens the selected spacedock's folder when it lives on that machine", () => {
    expect(src).toContain(
      "const target = c.demo ? null : (path ?? appStartPath(c, vm));",
    );
    expect(src).toContain('const at = target ? ["--path", target] : [];');
    expect(src).toContain('["screen", "editor", "open", vm, ...ssh, ...at]');
  });
  it("the path bar shows what the app opened, and a typed path opens in the app", () => {
    expect(src).toContain(
      'const shownPath = other && st.state === "gui" ? (st.path ?? null) : this.path;',
    );
    expect(src).toContain(
      "if (was?.gui) { await openChosenEditor(ctxFor(vm), vm, was.key, String(path)); return; }",
    );
  });
  it("typing in the bar starts from what it shows, not Neovim's last path", () => {
    expect(src).toContain(
      'const shown = st.vm === this.vm && st.plain && st.state === "gui" ? (st.path ?? "") : this.path;',
    );
  });
});
