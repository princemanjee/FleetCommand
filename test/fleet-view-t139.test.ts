import { describe, expect, it } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { readActivity } from "../src/screen-helpers.ts";
import "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
const load = (f: string): Promise<any> =>
  import(pathToFileURL(joinPath(p, modDir, f)).href);

describe("V18: Activity looks in the spacedock's folder", () => {
  it("sends the spacedock path as dir and finds the Claude logs of the folder and its berths", async () => {
    const act = await load("activity.js");
    const lib = await load("lib.js");
    const tmp = mkdtempSync(joinPath(p, tmpdir(), "fv-act-"));
    try {
      const repo = joinPath(p, tmp, "repo");
      const berth = joinPath(p, repo, ".fleet", "spacedock", "t1");
      const claude = joinPath(p, tmp, "claude");
      const key = (x: string) => x.replace(/[^a-zA-Z0-9]/g, "-").toLowerCase();
      for (const d of [repo, berth]) {
        const f = joinPath(p, claude, key(d));
        mkdirSync(f, { recursive: true });
        writeFileSync(joinPath(p, f, "s.jsonl"), '{"type":"user"}\n');
      }
      const sd = { slug: "local:repo", name: "repo", path: repo };
      const [req] = act.sessionProjects([sd]);
      expect(req).toEqual({ slug: "local:repo", dir: repo });

      const run = (dir: string) =>
        readActivity(
          { cap: 100000, projects: [{ slug: sd.slug, dir }] },
          { home: tmp, claudeDir: claude, codexDir: joinPath(p, tmp, "codex") },
        );
      // What the mod sent before: a folder under the herdr home that no agent works in.
      const before = run(lib.projectDir(sd.slug));
      expect(before).not.toContain("@@HVD");
      const after = run(req.dir);
      expect(after.match(/@@HVD/g)?.length).toBe(2);
      expect(after.match(/@@HVA/g)?.length).toBe(2);

      expect(act.matchCwd(berth, [sd])).toBe("local:repo");
      expect(act.matchCwd(repo, [sd])).toBe("local:repo");
      expect(act.matchCwd(lib.projectDir(sd.slug), [sd])).toBeNull();
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("skips a spacedock with no folder", async () => {
    const act = await load("activity.js");
    expect(
      act.sessionProjects([{ slug: "a" }, { slug: "b", path: "" }]),
    ).toEqual([]);
  });
});

describe("V19: nothing in the mod that only runs on Windows", () => {
  it("names the opener and the host from the system", async () => {
    const lib = await load("lib.js");
    expect(lib.hostOs("C:\\Users\\x")).toBe("windows");
    expect(lib.hostOs("D:/Users/x")).toBe("windows");
    expect(lib.hostOs("/Users/x")).toBe("macos");
    expect(lib.hostOs("/home/x")).toBe("linux");
    expect(lib.openerFor("windows")).toBe("explorer.exe");
    expect(lib.openerFor("macos")).toBe("open");
    expect(lib.openerFor("linux")).toBe("xdg-open");
  });

  it("opens a folder through the system opener and rejects when it fails", async () => {
    const lib = await load("lib.js");
    const { setExecHandler } = await import("./herdr-mod-mock.ts");
    const calls: string[][] = [];
    setExecHandler(async (c, a) => {
      calls.push([c, ...(a ?? [])]);
      return { code: 0, stdout: "", stderr: "" };
    });
    await lib.openPath("/some/folder");
    expect(calls).toEqual([[lib.openerFor(lib.hostOs()), "/some/folder"]]);
    setExecHandler(async () => {
      throw new Error("no such program");
    });
    await expect(lib.openPath("/x")).rejects.toThrow();
    setExecHandler(async () => ({ code: 0, stdout: "", stderr: "" }));
  });

  it("listens on a short socket file off Windows and a pipe on Windows", async () => {
    const ed = await load("editor.js");
    expect(ed.nvimListenAddress("windows", "a")).toBe("\\\\.\\pipe\\fv-nvim-a");
    for (const os of ["macos", "linux"]) {
      const a = ed.nvimListenAddress(os, "ed-a");
      expect(a).toBe("/tmp/fv-nvim-ed-a.sock");
      expect(a.length).toBeLessThan(100);
    }
  });

  it("installs with Homebrew on macOS, winget on Windows, and says so when it cannot", async () => {
    const ed = await load("editor.js");
    expect(ed.installCommand("macos", "editor")).toEqual([
      "brew",
      "install",
      "neovim",
      "git",
      "ripgrep",
    ]);
    expect(ed.installCommand("macos", "ripgrep")).toEqual([
      "brew",
      "install",
      "ripgrep",
    ]);
    expect(ed.installCommand("linux", "editor")).toBeNull();
    const win = ed.installCommand("windows", "editor");
    expect(win?.[0]).toBe("cmd.exe");
    expect(win?.[3]).toContain("Neovim.Neovim");
  });

  it("finds nvim with which on macOS and Linux, never where.exe or cmd.exe", async () => {
    const ed = await load("editor.js");
    const { setExecHandler } = await import("./herdr-mod-mock.ts");
    const seen: string[] = [];
    setExecHandler(async (c, a) => {
      seen.push(c);
      if (c === "which" && a?.[0] === "nvim")
        return { code: 0, stdout: "/opt/x/nvim\n", stderr: "" };
      if (c === "/opt/x/nvim")
        return { code: 0, stdout: "NVIM v0.10.1\n", stderr: "" };
      return { code: 1, stdout: "", stderr: "" };
    });
    const lib = await load("lib.js");
    if (lib.hostOs() === "windows") return;
    const tools = await ed.findTools(true);
    expect(tools.nvim).toBe("/opt/x/nvim");
    expect(tools.nvimVersion).toBe("0.10.1");
    expect(seen).not.toContain("where.exe");
    expect(seen).not.toContain("cmd.exe");
    setExecHandler(async () => ({ code: 0, stdout: "", stderr: "" }));
  });

  it("leaves no explorer.exe, winget or named pipe outside a Windows branch", () => {
    for (const f of readdirSync(modDir).filter((x) => x.endsWith(".js"))) {
      const text = readFileSync(joinPath(p, modDir, f), "utf8");
      if (f !== "lib.js") expect(text).not.toContain("explorer.exe");
      if (f !== "editor.js") expect(text).not.toMatch(/winget|cmd\.exe/);
      expect(text).not.toContain("const winPath");
    }
    const ed = readFileSync(joinPath(p, modDir, "editor.js"), "utf8");
    expect(ed).not.toMatch(/pipe: `/);
    expect(existsSync(joinPath(p, modDir, "nvim", "init.lua"))).toBe(true);
    expect(
      readFileSync(joinPath(p, modDir, "nvim", "init.lua"), "utf8"),
    ).not.toContain("--listen \\\\.");
  });
});

describe("V20: the sector list says why a sector is missing", () => {
  const json = {
    fleets: [
      { name: "local", local: true },
      { name: "gone", reachable: false, reason: "refused" },
    ],
    unreachable: [
      { name: "far", reason: "JSON-RPC error -32000 (spawn_failed): no ssh" },
    ],
  };
  it("keeps the unreachable sectors and their reasons", async () => {
    const lib = await load("lib.js");
    const r = lib.parseFleetListing(json);
    expect(r.fleets.map((f: { name: string }) => f.name)).toEqual(["local"]);
    expect(r.unreachable).toEqual([
      { name: "far", reason: "JSON-RPC error -32000 (spawn_failed): no ssh" },
      { name: "gone", reason: "refused" },
    ]);
    expect(lib.unreachableText(r.unreachable[0])).toBe(
      "sector far unreachable: JSON-RPC error -32000 (spawn_failed): no ssh",
    );
  });

  it("listFleets records them for the sidebar", async () => {
    const lib = await load("lib.js");
    const { setExecHandler } = await import("./herdr-mod-mock.ts");
    setExecHandler(async () => ({
      code: 0,
      stdout: JSON.stringify(json),
      stderr: "",
    }));
    const fleets = await lib.listFleets();
    expect(fleets.map((f: { name: string }) => f.name)).toEqual(["local"]);
    expect(
      lib.unreachableFleets().map((u: { name: string }) => u.name),
    ).toEqual(["far", "gone"]);
    setExecHandler(async () => ({ code: 0, stdout: "", stderr: "" }));
  });
});
