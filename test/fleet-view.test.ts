import { describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { type ExecResult, setExecHandler } from "./herdr-mod-mock.ts";

interface EngineResult {
  ok: boolean;
  out: string;
  json: unknown;
  err: string;
  error: { kind?: string; message?: string; hint?: string } | null;
}

interface LibEngineModule {
  fleetctlBin: () => string;
  hpCmd: () => string;
  buildEngineArgs: (
    positional: unknown[],
    options?: Record<string, unknown>,
  ) => string[];
  parseEngineResult: (
    r: ExecResult,
    opts?: { json?: boolean; command?: string[] },
  ) => EngineResult;
  engineHas: (...positional: string[]) => boolean;
  hp: (
    positional: unknown[],
    options?: Record<string, unknown>,
    timeout?: number,
  ) => Promise<EngineResult>;
  fleetctl: LibEngineModule["hp"];
}

const p = { platform: process.platform as Platform };

describe("fleet-view layout and mod", () => {
  const root = joinPath(p, import.meta.dir, "..");
  const layoutPath = joinPath(p, root, "layouts", "fleet-view.json");
  const modDir = joinPath(p, root, "mods", "fleet-view");
  const modJsonPath = joinPath(p, modDir, "mod.json");
  const libJsPath = joinPath(p, modDir, "lib.js");
  const licensePath = joinPath(p, modDir, "LICENSE");
  const noticePath = joinPath(p, root, "NOTICE");
  const cliPath = joinPath(p, root, "src", "cli.ts");
  const pkgPath = joinPath(p, root, "package.json");

  let libPromise: Promise<LibEngineModule> | undefined;
  const loadLib = (): Promise<LibEngineModule> => {
    libPromise ??= import(
      pathToFileURL(libJsPath).href
    ) as Promise<LibEngineModule>;
    return libPromise;
  };

  it("layout file exists and references fleet-view mod", () => {
    expect(existsSync(layoutPath)).toBe(true);
    const layout = JSON.parse(readFileSync(layoutPath, "utf8"));
    expect(layout.id).toBe("root");

    // Collect all mod references in layout
    const mods: string[] = [];
    function walk(node: unknown) {
      if (!node || typeof node !== "object") return;
      const n = node as Record<string, unknown>;
      if (
        n.content &&
        typeof n.content === "object" &&
        typeof (n.content as Record<string, unknown>).mod === "string"
      ) {
        mods.push((n.content as Record<string, unknown>).mod as string);
      }
      if (Array.isArray(n.children)) {
        for (const child of n.children) {
          walk(child);
        }
      }
    }
    walk(layout);

    expect(mods.length).toBeGreaterThan(0);
    expect(mods).toContain("fleet-view");
    expect(mods).not.toContain("hyper-view");
  });

  it("mod manifest exists with name fleet-view", () => {
    expect(existsSync(modJsonPath)).toBe(true);
    const modJson = JSON.parse(readFileSync(modJsonPath, "utf8"));
    expect(modJson.name).toBe("fleet-view");
  });

  it("lib.js defines MOD constant as fleet-view", () => {
    expect(existsSync(libJsPath)).toBe(true);
    const libContent = readFileSync(libJsPath, "utf8");
    expect(libContent).toContain('export const MOD = "fleet-view";');
    expect(libContent).not.toContain('export const MOD = "hyper-view";');
  });

  it("preserves upstream MIT license and Marcel S author credit", () => {
    expect(existsSync(licensePath)).toBe(true);
    const licenseText = readFileSync(licensePath, "utf8");
    expect(licenseText).toContain("MIT License");
    expect(licenseText).toContain("Copyright (c) 2026 Marcel S");
  });

  it("NOTICE records HyperView fork base commit and carried files", () => {
    expect(existsSync(noticePath)).toBe(true);
    const noticeText = readFileSync(noticePath, "utf8");
    expect(noticeText).toContain("### HyperView");
    expect(noticeText).toContain(
      "Base Commit: d710af9bdfcaa2c51921984498ccdabb172cc47e",
    );
    expect(noticeText).toContain("layouts/fleet-view.json");
    expect(noticeText).toContain("mods/fleet-view/main.js");
  });

  it("internal command references use fleet-view prefix", () => {
    const notifierText = readFileSync(
      joinPath(p, modDir, "notifier.js"),
      "utf8",
    );
    expect(notifierText).toContain('"fleet-view.mailbox"');
    expect(notifierText).not.toContain('"hyper-view.mailbox"');

    const paletteText = readFileSync(joinPath(p, modDir, "palette.js"), "utf8");
    expect(paletteText).toContain(`fleet-view.\${cmd}`);
    expect(paletteText).not.toContain(`hyper-view.\${cmd}`);
  });

  it("powershell appears only in Windows-only helpers and base64 packing is removed from lib.js", () => {
    const libText = readFileSync(libJsPath, "utf8");
    expect(libText).not.toContain("b64:");
    expect(libText).not.toMatch(/\bfunction\s+b64\b/);
    expect(libText).not.toContain("hpScript");

    // Windows-only helpers left for the next task (plan task 77).
    const allowedHelpers = new Set([
      "activity.js",
      "clipboard.js",
      "editor.js",
      "vmimport.js",
    ]);

    const jsFiles = readdirSync(modDir)
      .filter((f) => f.endsWith(".js"))
      .sort();

    for (const file of jsFiles) {
      const lines = readFileSync(joinPath(p, modDir, file), "utf8").split(
        /\r?\n/,
      );
      const hits = lines
        .map((line, i) => ({ line: i + 1, text: line }))
        .filter((x) => /powershell/i.test(x.text));
      if (hits.length === 0) continue;
      if (file === "lib.js") {
        // Only the Windows-only sleepMs helper may still mention PowerShell in lib.js.
        expect(hits).toHaveLength(1);
        expect(hits[0]?.text).toContain("function sleepMs");
      } else {
        expect(allowedHelpers.has(file)).toBe(true);
      }
    }
  });

  it("engine function builds plain fleetctl arguments with no base64 packing", async () => {
    const lib = await loadLib();
    expect(lib.fleetctlBin()).toBe("fleetctl");
    expect(lib.hpCmd()).toBe("fleetctl");
    expect(lib.fleetctl).toBe(lib.hp);

    const args = lib.buildEngineArgs(["task", "add", 'Fix "quotes" & $var'], {
      p: "demo",
      json: true,
      skipFalse: false,
      skipNull: null,
      skipUndef: undefined,
      tags: ["a", "b"],
      note: "line 1\nline 2 — café",
      empty: "",
    });
    expect(args).toEqual([
      "task",
      "add",
      'Fix "quotes" & $var',
      "--p",
      "demo",
      "--json",
      "--tags",
      "a,b",
      "--note",
      "line 1\nline 2 — café",
      "--empty",
      "",
    ]);
    for (const a of args) expect(a.startsWith("b64:")).toBe(false);
  });

  it("a usage block from an unknown command is reported by command name", async () => {
    const lib = await loadLib();
    const r = lib.parseEngineResult(
      {
        code: 1,
        stdout: "Usage: fleetctl --version | commission\n",
        stderr: "",
      },
      { command: ["lock", "vm1", "why"] },
    );
    expect(r.ok).toBe(false);
    expect(r.err).toBe("fleetctl lock is not a fleetctl command");
    expect(r.err).not.toContain("exit code");
  });

  it("commands fleetctl lacks are answered without running it, and the existing ones are kept", async () => {
    const lib = await loadLib();
    const calls: string[][] = [];
    setExecHandler(async (_cmd, args) => {
      calls.push(args ?? []);
      return { code: 0, stdout: "ok", stderr: "" };
    });
    for (const c of [
      ["lock", "vm1", "r"],
      ["unlock", "vm1"],
      ["vm", "rm", "vm1"],
      ["worktree", "merge", "T1"],
      ["mr", "show", "u"],
      ["limits"],
      ["maintain"],
      ["nudges", "flush"],
      ["install"],
      ["task", "rm", "T1"],
      ["project", "attach", "m"],
    ]) {
      const r = await lib.hp(c);
      expect(r.ok).toBe(false);
      expect(r.err).toContain("not available in fleetctl yet");
    }
    expect(calls).toEqual([]);
    expect(lib.engineHas("lock")).toBe(false);
    expect(lib.engineHas("task", "set")).toBe(true);
    expect(lib.engineHas("task", "done")).toBe(true);
  });

  it("engine function parses fleetctl JSON output and both error shapes", async () => {
    const lib = await loadLib();

    const textOk = lib.parseEngineResult({
      code: 0,
      stdout: "ok\n",
      stderr: "",
    });
    expect(textOk).toEqual({
      ok: true,
      out: "ok",
      json: null,
      err: "",
      error: null,
    });

    const jsonOk = lib.parseEngineResult(
      {
        code: 0,
        stdout: '\uFEFF{"status":"ok","items":[1,2]}\n',
        stderr: "",
      },
      { json: true },
    );
    expect(jsonOk.ok).toBe(true);
    expect(jsonOk.json).toEqual({ status: "ok", items: [1, 2] });
    expect(jsonOk.out).toBe('{"status":"ok","items":[1,2]}');
    expect(jsonOk.err).toBe("");
    expect(jsonOk.error).toBeNull();

    const jsonErr = lib.parseEngineResult(
      {
        code: 1,
        stdout: "",
        stderr:
          '{"error":{"kind":"core_not_running","message":"herdr-core is not running","hint":"start it"}}\n',
      },
      { json: true },
    );
    expect(jsonErr.ok).toBe(false);
    expect(jsonErr.err).toBe("herdr-core is not running");
    expect(jsonErr.error).toEqual({
      kind: "core_not_running",
      message: "herdr-core is not running",
      hint: "start it",
    });

    const warnThenJsonErr = lib.parseEngineResult({
      code: 1,
      stdout: "",
      stderr:
        'fleetctl teardown: warning line\n{"error":{"kind":"refused","message":"dirty berth"}}\n',
    });
    expect(warnThenJsonErr.ok).toBe(false);
    expect(warnThenJsonErr.err).toBe("dirty berth");
    expect(warnThenJsonErr.error).toEqual({
      kind: "refused",
      message: "dirty berth",
    });

    const plainErr = lib.parseEngineResult({
      code: 1,
      stdout: "",
      stderr: "fleetctl spacedock set: no spacedock named demo\n",
    });
    expect(plainErr.ok).toBe(false);
    expect(plainErr.err).toBe("no spacedock named demo");
    expect(plainErr.error).toBeNull();

    const exitOnlyErr = lib.parseEngineResult({
      code: 2,
      stdout: "",
      stderr: "",
    });
    expect(exitOnlyErr.ok).toBe(false);
    expect(exitOnlyErr.err).toBe("exit code 2");
    expect(exitOnlyErr.error).toBeNull();
  });

  it("hp() calls fleetctl directly and handles exec failures", async () => {
    const lib = await loadLib();
    const seen: Array<{
      command: string;
      args?: string[];
      options?: { timeout?: number };
    }> = [];
    setExecHandler(async (command, args, options) => {
      seen.push({ command, args, options });
      return { code: 0, stdout: '[{"name":"alpha"}]\n', stderr: "" };
    });

    const ok = await lib.hp(["spacedock", "ls"], { json: true }, 12345);
    expect(seen).toEqual([
      {
        command: "fleetctl",
        args: ["spacedock", "ls", "--json"],
        options: { timeout: 12345 },
      },
    ]);
    expect(ok.ok).toBe(true);
    expect(ok.json).toEqual([{ name: "alpha" }]);

    setExecHandler(async () => {
      throw new Error("spawn fleetctl ENOENT");
    });
    const failed = await lib.hp(["--version"]);
    expect(failed.ok).toBe(false);
    expect(failed.err).toBe("spawn fleetctl ENOENT");
    expect(failed.error).toEqual({
      kind: "exec_failed",
      message: "spawn fleetctl ENOENT",
    });
  });

  it("hp() round-trips JSON and structured errors against the real fleetctl CLI", async () => {
    const lib = await loadLib();
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
      version: string;
    };
    let extraEnv: Record<string, string> = {};
    setExecHandler(async (command, args = []) => {
      expect(command).toBe("fleetctl");
      const res = spawnSync(process.execPath, [cliPath, ...args], {
        encoding: "utf8",
        env: { ...process.env, ...extraEnv },
        stdio: ["ignore", "pipe", "pipe"],
      });
      return {
        code: res.status ?? 1,
        stdout: res.stdout ?? "",
        stderr: res.stderr ?? "",
      };
    });

    const ver = await lib.hp(["--version"]);
    expect(ver.ok).toBe(true);
    expect(ver.out).toBe(pkg.version);

    const stats = await lib.hp(["stats"], { json: true });
    expect(stats.ok).toBe(true);
    const s = stats.json as {
      cpu: { cores: number; usagePercent: number };
      memory: { totalBytes: number; usedBytes: number };
    };
    expect(s.cpu.cores).toBeGreaterThan(0);
    expect(s.memory.totalBytes).toBeGreaterThan(0);

    extraEnv = { HC_SESSION: "fleet-view-t76-unused" };
    const noCore = await lib.hp(["hc", "status"], { json: true });
    expect(noCore.ok).toBe(false);
    expect(noCore.error?.kind).toBe("core_not_running");
    expect(noCore.err.length).toBeGreaterThan(0);
  });

  it("herdr-app check passes when herdr-app executable is found", () => {
    const candidates = [
      process.env.HERDR_APP_PATH,
      process.env.LOCALAPPDATA
        ? joinPath(
            p,
            process.env.LOCALAPPDATA,
            "Programs",
            "herdr-app",
            "herdr-app.exe",
          )
        : undefined,
      "/Applications/herdr-app.app/Contents/MacOS/herdr-app",
      "herdr-app",
    ].filter(Boolean) as string[];

    const herdrBin = candidates.find((cand) => existsSync(cand)) ?? null;
    if (herdrBin) {
      const res = spawnSync(herdrBin, ["check", modDir], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 30000,
      });
      expect(res.status).toBe(0);
    }
  });
});
