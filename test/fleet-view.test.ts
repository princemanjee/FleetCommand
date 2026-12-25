import { describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { checkMod, findHerdrApp } from "../src/install.ts";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  type ExecResult,
  notifyCalls,
  resetHcHandler,
  resetReadTextFileHandler,
  setAgentsList,
  setExecHandler,
  setHcHandler,
  setReadTextFileHandler,
  setTerminalsList,
  setZoom,
  sharedStore,
  writeTextFileCalls,
} from "./herdr-mod-mock.ts";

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

  it("a spacedock's agents include its live dispatched Commanders, from the terminals' fleet labels", async () => {
    type Ag = {
      name: string;
      address?: string;
      role: string;
      task?: string;
      class: string;
    };
    const lib = (await loadLib()) as unknown as {
      commandersOf: (fleet: string, sd: string, list: unknown[]) => Ag[];
      withCommanders: (
        a: Ag[],
        fleet: string,
        sd: string,
        list: unknown[],
      ) => Ag[];
    };
    const labels = (sd: string, task: string) => ({
      "fleet.spacedock": sd,
      "fleet.role": "commander",
      "fleet.task": task,
      "fleet.class": "claude-code",
    });
    const terms = [
      {
        address: "t38",
        name: "cmd-p1.t1",
        state: "live",
        labels: labels("acc", "P1.T1"),
      },
      {
        address: "t39",
        name: "cmd-p1.t2",
        state: "dead",
        labels: labels("acc", "P1.T2"),
      },
      {
        address: "t40",
        name: "cmd-x",
        state: "live",
        labels: labels("other", "X"),
      },
      { address: "t41", name: "plain shell", state: "live", labels: null },
      {
        address: "mac/t5",
        name: "cmd-remote",
        state: "live",
        labels: labels("acc", "R1"),
      },
    ];
    const local = lib.commandersOf("local", "acc", terms);
    expect(local.map((a) => [a.name, a.address, a.role, a.task])).toEqual([
      ["cmd-p1.t1", "t38", "commander", "P1.T1"],
    ]);
    expect(lib.commandersOf("mac", "acc", terms).map((a) => a.name)).toEqual([
      "cmd-remote",
    ]);
    // The roster comes first and a name it already holds is not added twice.
    const roster = [{ name: "cmd-p1.t1", role: "lead", class: "codex" }];
    expect(
      lib.withCommanders(roster, "local", "acc", terms).map((a) => a.role),
    ).toEqual(["lead"]);
    expect(lib.withCommanders([], "local", "none", terms)).toEqual([]);
  });

  it("engine function builds plain fleetctl arguments with no base64 packing", async () => {
    const lib = (await loadLib()) as LibEngineModule & {
      resetFleetctl: () => void;
    };
    // The program name comes from the machine's recorded fleetctl.json (set by an earlier test or an install),
    // so start from no recorded program: the test then holds on any machine and any install path.
    lib.resetFleetctl();
    setReadTextFileHandler(async () => null);
    try {
      expect(lib.fleetctlBin()).toBe("fleetctl");
      expect(lib.hpCmd()).toBe("fleetctl");
      expect(lib.fleetctl).toBe(lib.hp);
    } finally {
      lib.resetFleetctl();
      resetReadTextFileHandler();
    }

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

  it("runs the fleetctl named in the mod's fleetctl.json, and says on screen when fleetctl cannot start", async () => {
    const lib = (await loadLib()) as unknown as LibEngineModule & {
      parseFleetctlFile: (
        t: string | null,
      ) => { command: string; args: string[] } | null;
      primeFleetctl: (now?: number) => Promise<void>;
      resetFleetctl: () => void;
      fleetctlFile: () => string;
      fleetctlProblem: () => {
        reason: string;
        command: string;
        slow?: boolean;
      } | null;
      fleetctlProblemText: () => string;
    };
    expect(lib.parseFleetctlFile(null)).toBeNull();
    expect(lib.parseFleetctlFile("not json")).toBeNull();
    expect(lib.parseFleetctlFile('{"args":["x"]}')).toBeNull();
    expect(
      lib.parseFleetctlFile('﻿{"command":"/opt/fleetctl","args":["a",3]}'),
    ).toEqual({ command: "/opt/fleetctl", args: ["a"] });

    const calls: Array<{ command: string; args?: string[] }> = [];
    try {
      lib.resetFleetctl();
      setReadTextFileHandler(async (path) =>
        path === lib.fleetctlFile()
          ? JSON.stringify({ command: "/opt/bun", args: ["/repo/src/cli.ts"] })
          : null,
      );
      setExecHandler(async (command, args) => {
        calls.push({ command, args });
        return { code: 0, stdout: "[]", stderr: "" };
      });
      await lib.primeFleetctl();
      const ok = await lib.hp(["spacedock", "ls"], { json: true });
      expect(ok.ok).toBe(true);
      expect(calls.at(-1)).toEqual({
        command: "/opt/bun",
        args: ["/repo/src/cli.ts", "spacedock", "ls", "--json"],
      });
      expect(lib.hpCmd()).toBe("/opt/bun /repo/src/cli.ts");
      expect(lib.fleetctlProblem()).toBeNull();

      // fleetctl cannot be started: the call fails and every screen gets a plain sentence with the fix.
      lib.resetFleetctl();
      setReadTextFileHandler(async () => null);
      setExecHandler(async () => {
        throw new Error("cannot run fleetctl: program not found");
      });
      const bad = await lib.hp(["spacedock", "ls"], { json: true });
      expect(bad.ok).toBe(false);
      expect(lib.fleetctlProblem()?.reason).toContain("program not found");
      expect(lib.fleetctlProblemText()).toContain(
        "FleetView cannot run fleetctl (fleetctl)",
      );
      expect(lib.fleetctlProblemText()).toContain("fleetctl install ui");

      // It starts again: the notice goes away.
      setExecHandler(async () => ({ code: 0, stdout: "[]", stderr: "" }));
      await lib.hp(["spacedock", "ls"], { json: true });
      expect(lib.fleetctlProblem()).toBeNull();
      expect(lib.fleetctlProblemText()).toBe("");

      // A call the app stopped at its time limit: fleetctl is there but slow, so the notice says so and
      // never sends the person to reinstall.
      setExecHandler(async () => {
        throw new Error(
          "`herdr.exec`: /opt/fleetctl took longer than 20 s and was stopped",
        );
      });
      await lib.hp(["spacedock", "ls"], { json: true });
      expect(lib.fleetctlProblem()?.slow).toBe(true);
      expect(lib.fleetctlProblemText()).toContain(
        "fleetctl is answering slowly",
      );
      expect(lib.fleetctlProblemText()).not.toContain("install ui");
      setExecHandler(async () => ({ code: 0, stdout: "[]", stderr: "" }));
      await lib.hp(["spacedock", "ls"], { json: true });
      expect(lib.fleetctlProblem()).toBeNull();

      // The very first call, before the file is read, with no fleetctl on PATH: it runs the recorded one.
      lib.resetFleetctl();
      setReadTextFileHandler(async (path) =>
        path === lib.fleetctlFile()
          ? JSON.stringify({ command: "/opt/fleetctl", args: [] })
          : null,
      );
      setExecHandler(async (command, args) => {
        if (command === "fleetctl")
          throw new Error("cannot run fleetctl: program not found");
        calls.push({ command, args });
        return { code: 0, stdout: "[]", stderr: "" };
      });
      const first = await lib.hp(["spacedock", "ls"], { json: true });
      expect(first.ok).toBe(true);
      expect(calls.at(-1)?.command).toBe("/opt/fleetctl");
      expect(lib.fleetctlProblem()).toBeNull();
    } finally {
      lib.resetFleetctl();
      resetReadTextFileHandler();
      setExecHandler(async () => ({ code: 0, stdout: "", stderr: "" }));
    }
  });

  it("the plan tree and map list each spacedock's own plan, from fleetctl plan list", async () => {
    const art = (await import(
      pathToFileURL(joinPath(p, modDir, "artifacts.js")).href
    )) as {
      spacedockPlanEntry: (
        sd: Record<string, unknown>,
        items: unknown[],
      ) => {
        key: string;
        title: string;
        planOf: string;
        hasTree: boolean;
        h: { machine: string | null };
        body: { text: string; tree: Array<{ id: string }> };
      };
    };
    const e = art.spacedockPlanEntry(
      { name: "Alpha", slug: "local:Alpha", path: "/w/Alpha", fleet: "local" },
      [
        {
          id: "E1",
          level: "epic",
          parent: null,
          title: "Planet one",
          status: "doing",
        },
        {
          id: "E1.SS1",
          level: "feature",
          parent: "E1",
          title: "Station",
          status: "doing",
        },
        {
          id: "E1.SS1.SH1",
          level: "sprint",
          parent: "E1.SS1",
          title: "Ship",
          status: "doing",
        },
        {
          id: "E1.SS1.SH1.T1",
          level: "task",
          parent: "E1.SS1.SH1",
          title: "Done task",
          status: "done",
        },
        {
          id: "E1.SS1.SH1.T2",
          level: "task",
          parent: "E1.SS1.SH1",
          title: "Open task",
        },
        { id: "junk", level: "nonsense", title: "dropped" },
      ],
    );
    expect(e.key).toBe("sd|local:Alpha");
    expect(e.title).toBe("Alpha plan");
    expect(e.planOf).toBe("Alpha");
    expect(e.h.machine).toBeNull();
    expect(e.hasTree).toBe(true);
    expect(e.body.tree.map((x) => x.id)).toEqual([
      "E1",
      "E1.SS1",
      "E1.SS1.SH1",
      "E1.SS1.SH1.T1",
      "E1.SS1.SH1.T2",
    ]);
    expect(e.body.text).toContain(
      "1 Planet · 1 Space Station · 1 Ship · 2 Tasks",
    );
    expect(e.body.text).toContain("1 of 2 Tasks done.");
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
      ["mr", "show", "u"],
      ["limits"],
      ["maintain"],
      ["nudges", "flush"],
      ["install"],
      ["vm", "add", "m"],
      ["vm", "password", "m"],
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

    // Whole seconds: on a Mac the call goes through herdr-core, whose limit is in seconds (P1.SS2.SH1.T10).
    const ok = await lib.hp(["spacedock", "ls"], { json: true }, 12000);
    expect(seen).toEqual([
      {
        command: "fleetctl",
        args: ["spacedock", "ls", "--json"],
        options: { timeout: 12000 },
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
    expect(ver.out).toBe(`${pkg.version} (source checkout)`);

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

  it.skipIf(process.env.FLEET_UI_TESTS !== "1")(
    "herdr-app check passes on mods/fleet-view where herdr-app is installed (runs only when FLEET_UI_TESTS=1)",
    () => {
      // The same finder `fleetctl install ui` uses, so the check runs wherever the app is installed
      // (on macOS it is ~/.local/bin/herdr-app or Herdr.app, which a fixed list of paths missed).
      const program = findHerdrApp({ includeDefault: true });
      if (program === undefined) {
        console.log("skip: herdr-app is not installed on this machine");
        return;
      }
      // A Herdr home of its own: the check runs the mod's init for real.
      const home = mkdtempSync(joinPath(p, tmpdir(), "fc-fv-check-"));
      try {
        const r = checkMod(program, modDir, {
          env: { ...process.env, HERDR_APP_HOME: home },
        });
        expect(r.lines.join("\n")).toContain("check passed");
        expect(r.code).toBe(0);
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    },
  );

  it("every fleet-view module loads, uses only supported runtime APIs, and NOTICE paths exist", async () => {
    const files = readdirSync(modDir).filter((n) => n.endsWith(".js"));
    for (const f of files) {
      const src = readFileSync(joinPath(p, modDir, f), "utf8");
      // gpui-kit.d.ts does not expose fs.appendFile or a global Buffer in herdr-app.
      expect(src).not.toMatch(/\bfs\.appendFile\b/);
      expect(src).not.toMatch(/\bBuffer\.from\b/);
      if (f === "main.js" || f === "views.js" || f === "demo.js") continue;
      await import(pathToFileURL(joinPath(p, modDir, f)).href);
    }
    expect(files.length).toBeGreaterThan(30);

    // Every fleet-view file listed in NOTICE must exist on disk.
    const noticeText = readFileSync(noticePath, "utf8");
    const listed = [
      ...noticeText.matchAll(/^\s*-\s+(mods\/fleet-view\/\S+)/gm),
    ].map((m) => m[1] ?? "");
    expect(listed.length).toBeGreaterThan(50);
    for (const rel of listed) {
      expect(existsSync(joinPath(p, root, ...rel.split("/")))).toBe(true);
    }
  });

  it("carry-over record lists every changed file and every non-applicable repair", () => {
    const docPath = joinPath(p, root, "docs", "fleet-view-carry-over.md");
    expect(existsSync(docPath)).toBe(true);
    const doc = readFileSync(docPath, "utf8");
    const expectedFiles = [
      "layouts/fleet-view.json",
      "mods/fleet-view/actions.js",
      "mods/fleet-view/activity.js",
      "mods/fleet-view/activityview.js",
      "mods/fleet-view/agentsview.js",
      "mods/fleet-view/artifacts.js",
      "mods/fleet-view/attention.js",
      "mods/fleet-view/charts.js",
      "mods/fleet-view/chat.js",
      "mods/fleet-view/clipboard.js",
      "mods/fleet-view/dashboard.js",
      "mods/fleet-view/decisions.js",
      "mods/fleet-view/editor.js",
      "mods/fleet-view/extusage.js",
      "mods/fleet-view/form.js",
      "mods/fleet-view/lib.js",
      "mods/fleet-view/mailbox.js",
      "mods/fleet-view/main.js",
      "mods/fleet-view/mapview.js",
      "mods/fleet-view/notifier.js",
      "mods/fleet-view/palette.js",
      "mods/fleet-view/projectactivity.js",
      "mods/fleet-view/search.js",
      "mods/fleet-view/secrets.js",
      "mods/fleet-view/secretwizard.js",
      "mods/fleet-view/shortcuts.js",
      "mods/fleet-view/sidebar.js",
      "mods/fleet-view/status.js",
      "mods/fleet-view/supervisor.js",
      "mods/fleet-view/taskpanel.js",
      "mods/fleet-view/toast.js",
      "mods/fleet-view/toolbar.js",
      "mods/fleet-view/vmview.js",
      "mods/fleet-view/workspace.js",
    ];
    for (const f of expectedFiles) {
      expect(doc).toContain(f);
    }
    expect(doc).toContain("hp.ps1");
    expect(doc).toContain("b64:");
    expect(doc).toContain("activity.ps1");
    expect(doc).toContain("Set-Clipboard");
    expect(doc).toContain("writeTree");
    expect(doc).toContain("REMOTE_PY");
  });

  it("67-action audit fixes: projectKind, hp refusal guard, formRefusal, attachState, writeHerdrFile, and clickable toasts", async () => {
    const layout = JSON.parse(readFileSync(layoutPath, "utf8")) as {
      toast?: string;
    };
    expect(layout.toast).toBe("fleet-view");

    type Mod = Record<string, (...args: unknown[]) => unknown>;
    const lib = (await import(pathToFileURL(libJsPath).href)) as Mod;
    const formMod = (await import(
      pathToFileURL(joinPath(p, modDir, "form.js")).href
    )) as Mod;
    const vmviewMod = (await import(
      pathToFileURL(joinPath(p, modDir, "vmview.js")).href
    )) as Mod;
    const toastMod = (await import(
      pathToFileURL(joinPath(p, modDir, "toast.js")).href
    )) as Mod;

    expect(lib.projectKind?.({ slug: "demo-api" })).toBe("real");
    expect(
      lib.projectKind?.({
        slug: "herdr-fm-local-alpha",
        fm: true,
        herdr: true,
      }),
    ).toBe("fm-local");
    expect(
      lib.projectKind?.({
        slug: "herdr-fm-mac-beta",
        fm: true,
        fmMachine: "mac",
        herdr: true,
      }),
    ).toBe("fm-remote");
    expect(lib.projectKind?.({ slug: "herdr-space", herdr: true })).toBe(
      "herdr",
    );
    expect(lib.isEngineProject?.("demo-api")).toBe(true);
    expect(lib.isEngineProject?.("herdr-fm-local-alpha")).toBe(false);

    // hp() refuses engine writes on herdr-* projects without spawning fleetctl
    let spawned = false;
    setExecHandler(async () => {
      spawned = true;
      return { code: 0, stdout: "", stderr: "" };
    });
    const refused = (await lib.hp?.(["task", "add", "Test"], {
      p: "herdr-fm-local-alpha",
    })) as { ok: boolean; refused?: boolean; err: string };
    expect(spawned).toBe(false);
    expect(refused.ok).toBe(false);
    expect(refused.refused).toBe(true);
    expect(refused.err).toContain("firstmate");

    // formRefusal blocks engine-only dialogs on non-engine projects
    expect(
      formMod.formRefusal?.("task-add", { project: "herdr-fm-local-alpha" }),
    ).toContain("firstmate");
    expect(
      formMod.formRefusal?.("task-add", { project: "demo-api" }),
    ).toBeNull();
    expect(
      formMod.formRefusal?.("vm-attach", { project: "herdr-fm-local-alpha" }),
    ).toBeNull();

    // attachState marks a project's home machine and Herdr-only SSH constraints as fixed
    const fmProj = {
      slug: "herdr-fm-mac-beta",
      name: "Beta",
      fm: true,
      herdr: true,
      fmMachine: "mac",
      machines: ["mac"],
    };
    expect(vmviewMod.attachState?.(fmProj, { name: "mac" })).toEqual({
      on: true,
      fixed: "lives here",
      why: expect.stringContaining("lives on mac"),
    });
    expect(vmviewMod.attachState?.(fmProj, { name: "worker-01" })).toEqual({
      on: false,
      fixed: null,
      why: "",
    });
    const realProj = {
      slug: "demo-api",
      name: "Demo API",
      machines: ["mac"],
    };
    expect(
      vmviewMod.attachState?.(realProj, { name: "mac", herdr: true }),
    ).toEqual({
      // fleetctl detaches a sector by name (plan task P1.SS2.SH1.T2): the chip toggles.
      on: true,
      fixed: null,
      why: "",
    });

    // setLocalAttach / writeHerdrFile write through writeTextFile
    writeTextFileCalls.length = 0;
    setReadTextFileHandler(async () => null);
    try {
      await lib.setLocalAttach?.("herdr-fm-local-alpha", "worker-01", true);
    } finally {
      resetReadTextFileHandler();
    }
    expect(writeTextFileCalls).toHaveLength(1);
    expect(writeTextFileCalls[0]?.path).toContain("attached-machines.json");
    expect(JSON.parse(writeTextFileCalls[0]?.text ?? "{}")).toEqual({
      "herdr-fm-local-alpha": ["worker-01"],
    });

    // toast() calls notify() with a clickable terminal action; toastClick routes local vs remote
    notifyCalls.length = 0;
    lib.toast?.("Done", "Worker finished", "success", {
      live: { address: "mac-studio/t54", remote: true },
    });
    expect(notifyCalls).toHaveLength(1);
    expect(notifyCalls[0]?.title).toBe("Done");
    expect(notifyCalls[0]?.action).toEqual({
      name: "terminal.peek",
      args: { terminal: "mac-studio/t54" },
    });

    const ranLocal: Array<[string, unknown]> = [];
    const localResult = toastMod.toastClick?.(
      { action: { name: "agent.focus", args: { terminal: "t19" } } },
      (name: unknown, args: unknown) => {
        ranLocal.push([String(name), args]);
      },
      [{ address: "t19" }],
    );
    expect(localResult).toEqual([
      ["agent.focus", { terminal: "t19" }],
      ["layout.select", { stack: "mp-center", child: "mp-terms" }],
      ["pane.focus", { terminal: "t19" }],
    ]);

    setTerminalsList([{ address: "mac-studio/t54", state: "live" }]);
    const peekResult = toastMod.toastClick?.({
      action: { name: "agent.focus", args: { terminal: "mac-studio/t54" } },
    }, () => {}, [{ address: "t19" }]);
    expect(peekResult).toEqual([["termpeek", { terminal: "mac-studio/t54" }]]);

    setTerminalsList([]);
    const deadResult = toastMod.toastClick?.({
      action: { name: "agent.focus", args: { terminal: "mac-studio/t99" } },
    }, () => {}, [{ address: "t19" }]);
    expect(deadResult).toEqual([
      ["unreachable", { terminal: "mac-studio/t99" }],
    ]);
  });

  it("zones, unified counting, data age, Mac/PC labels, and start requests in lib.js", async () => {
    type Mod = Record<string, (...args: unknown[]) => unknown>;
    const lib = (await import(pathToFileURL(libJsPath).href)) as Mod;

    const nowIso = new Date().toISOString();
    const oldIso = new Date(Date.now() - 5 * 86400000).toISOString();
    setAgentsList([]);
    sharedStore.delete("mp.pastShipsDays");
    sharedStore.delete("mp.waiting");

    const proj = {
      slug: "herdr-fm-mac-alpha",
      name: "Alpha (mac)",
      dir: "/repos/Alpha",
      fm: true,
      herdr: true,
      fmMachine: "mac-studio",
      agents: [
        { name: "cmd-1", app: "claude" },
        { name: "cmd-2", app: "codex" },
        { name: "cmd-3", app: "gemini" },
        {
          name: "cmd-req",
          app: "claude",
          startReq: { state: "pending", at: nowIso },
        },
        { name: "cmd-old", app: "antigravity" },
        { name: "cmd-recent", app: "claude" },
      ],
      tasks: [
        { id: "E1", title: "Epic", kind: "epic", status: "blocked" },
        { id: 2, title: "Build UI", status: "doing", agent: "cmd-1" },
        {
          id: 3,
          title: "Need API key",
          status: "blocked",
          agent: "cmd-2",
          blocked_reason: "Waiting on credentials",
        },
        { id: 4, title: "Write tests", status: "todo", agent: "cmd-3" },
        {
          id: 5,
          title: "Old shipped",
          status: "done",
          agent: "cmd-old",
          completed: oldIso,
        },
        {
          id: 6,
          title: "Fresh shipped",
          status: "done",
          agent: "cmd-recent",
          completed: nowIso,
        },
      ],
    };

    // shipState maps each ship to its legend zone with a deciding reason
    expect(
      (
        lib.shipState?.(proj, proj.agents[0], {
          status: "working",
          address: "mac-studio/t1",
          remote: true,
        }) as { state: string }
      ).state,
    ).toBe("working");
    expect(
      (lib.shipState?.(proj, proj.agents[1], null) as { state: string }).state,
    ).toBe("blocked");
    expect(
      (lib.shipState?.(proj, proj.agents[2], null) as { state: string }).state,
    ).toBe("stopped");
    expect(
      (lib.shipState?.(proj, proj.agents[3], null) as { state: string }).state,
    ).toBe("waiting");
    expect(
      (lib.shipState?.(proj, proj.agents[4], null) as { state: string }).state,
    ).toBe("gone");
    expect(
      (lib.shipState?.(proj, proj.agents[5], null) as { state: string }).state,
    ).toBe("review");

    // stripPast moves past ships (state === "gone") into p.pastAgents
    const stripped = lib.stripPast?.(proj) as {
      agents: Array<{ name: string }>;
      pastAgents?: Array<{ name: string }>;
    };
    expect(stripped.agents.map((a) => a.name)).toEqual([
      "cmd-1",
      "cmd-2",
      "cmd-3",
      "cmd-req",
      "cmd-recent",
    ]);
    expect(stripped.pastAgents?.map((a) => a.name)).toEqual(["cmd-old"]);

    // shipCounts and workingAgents match shipState
    const sc = lib.shipCounts?.([stripped]) as Record<string, number>;
    expect(sc).toEqual({
      working: 0,
      waiting: 0,
      asks: 0,
      error: 0,
      starting: 1, // cmd-req: asked for, no terminal yet
      silent: 0,
      review: 0,
      // cmd-1, cmd-2, cmd-3 and cmd-recent have no terminal and were not put to sleep: they ended, and are in no count.
      stopped: 0,
      unheard: 0,
    });
    expect(lib.workingAgents?.([stripped])).toBe(0);

    // taskSets deduplicates across machine copies of the same projectBase and skips epics
    const projDup = {
      ...proj,
      slug: "herdr-fm-local-alpha",
      name: "Alpha",
      fmMachine: null,
    };
    expect(lib.projectBase?.(proj)).toBe("fm:Alpha");
    expect(lib.projectBase?.(projDup)).toBe("fm:Alpha");
    const ts = lib.taskSets?.([proj, projDup]) as {
      open: number;
      board: number;
      doing: unknown[];
      blocked: unknown[];
      review: unknown[];
      todo: unknown[];
    };
    expect(ts.open).toBe(3);
    expect(ts.board).toBe(3);
    expect(ts.doing).toHaveLength(1);
    expect(ts.blocked).toHaveLength(1);
    expect(ts.todo).toHaveLength(1);
    expect(ts.review).toHaveLength(0);

    // machineOnline prefers herdr-core live sync over a failing stats probe
    setHcHandler(async () => ({
      code: 0,
      stdout: JSON.stringify({
        terminals: [
          {
            address: "mac-studio/t54",
            name: "cmd-1",
            agent: "claude-code",
            state: "live",
            status: "working",
          },
        ],
        machines: [{ name: "mac-studio", state: "connected" }],
      }),
      stderr: "",
    }));
    try {
      lib.fmRefresh?.();
      await lib.fmProjects?.();
    } finally {
      resetHcHandler();
    }
    expect(
      lib.machineOnline?.(
        { name: "mac-studio" },
        { "mac-studio": { ok: false } },
      ),
    ).toBe(true);
    expect(
      (lib.liveSync?.() as Array<{ machine: string | null; ok: boolean }>).some(
        (r) => r.machine === "mac-studio" && r.ok,
      ),
    ).toBe(true);
    expect(lib.machineOnline?.({ name: "local", local: true }, {})).toBe(true);
    expect(lib.machineOnline?.({ name: "vm1" }, { vm1: { ok: true } })).toBe(
      true,
    );
    expect(lib.machineOnline?.({ name: "vm2" }, { vm2: { ok: false } })).toBe(
      false,
    );

    // Mac and PC labels + tool names
    expect(
      lib.agentMachine?.(proj, proj.agents[0], { address: "mac-studio/t5" }),
    ).toBe("mac-studio");
    expect(lib.machineShort?.("mac-studio")).toBe("Mac");
    expect(lib.machineShort?.(null, "windows")).toBe("PC");
    // This computer is named by its own system, never "PC" on a Mac (task 154).
    expect(lib.machineShort?.(null, "macos")).toBe("Mac");
    expect(lib.machineShort?.(null, "linux")).toBe("Linux");
    expect(lib.machineShort?.("desktop-7q", "macos")).toBe("desktop");
    expect(lib.toolName?.("claude-code")).toBe("Claude Code");
    expect(lib.toolName?.("antigravity")).toBe("Antigravity");

    // Data age formatting
    expect(lib.hms?.(0)).toBe("never");
    expect(lib.hms?.(new Date("2026-11-20T09:05:07").getTime())).toBe(
      "09:05:07",
    );

    // Start requests to firstmate: append one JSONL line to <home>/data/hyperview-requests.jsonl
    const tmpHome = mkdtempSync(joinPath(p, tmpdir(), "fv-fm-"));
    try {
      setReadTextFileHandler(async (filePath) => {
        if (filePath.endsWith("firstmate-homes.json")) {
          return JSON.stringify([{ machine: null, home: tmpHome }]);
        }
        return null;
      });
      const localProj = {
        slug: "herdr-fm-local-alpha",
        name: "Alpha",
        dir: `${tmpHome}/projects/Alpha`,
        fm: true,
        herdr: true,
        fmMachine: null,
        agents: [{ name: "worker-1", app: "claude" }],
        tasks: [],
      };
      const sendRes = (await lib.sendStartRequest?.(
        localProj,
        localProj.agents[0],
        "unit test start request",
      )) as { ok: boolean; req?: { id: string; at: string; worker: string } };
      expect(sendRes.ok).toBe(true);
      const reqFile = joinPath(p, tmpHome, "data", "hyperview-requests.jsonl");
      expect(existsSync(reqFile)).toBe(true);
      const raw = readFileSync(reqFile, "utf8");
      expect(raw.endsWith("\n")).toBe(true);
      const parsed = lib.fmRequests?.(raw) as Array<{
        id: string;
        worker: string;
        state: string;
        project: string;
        action: string;
      }>;
      expect(parsed).toHaveLength(1);
      expect(parsed[0]?.action).toBe("start-worker");
      expect(parsed[0]?.project).toBe("Alpha");
      expect(parsed[0]?.worker).toBe("worker-1");
      expect(parsed[0]?.state).toBe("pending");
      expect(lib.reqTime?.(parsed[0])).toMatch(/^\d{2}:\d{2}$/);

      // Duplicate while pending is refused without writing a second line
      const dupRes = (await lib.sendStartRequest?.(
        {
          ...localProj,
          agents: [{ name: "worker-1", startReq: parsed[0] }],
        },
        { name: "worker-1" },
        "second try",
      )) as { ok: boolean; pending?: { id: string } };
      expect(dupRes.ok).toBe(false);
      expect(dupRes.pending?.id).toBe(parsed[0]?.id);
      expect(readFileSync(reqFile, "utf8").trim().split("\n")).toHaveLength(1);

      // Refused and done lines close pending requests in fmRequests
      const withRefused = lib.fmRequests?.(
        `${raw}${JSON.stringify({ id: parsed[0]?.id, refused: "paused by owner", at: nowIso })}\n`,
      ) as Array<{ state: string; reason: string }>;
      expect(withRefused[0]?.state).toBe("refused");
      expect(withRefused[0]?.reason).toBe("paused by owner");

      const withDone = lib.fmRequests?.(
        `${raw}${JSON.stringify({ id: parsed[0]?.id, done: true, at: nowIso })}\n`,
      ) as Array<{ state: string }>;
      expect(withDone[0]?.state).toBe("done");
    } finally {
      resetReadTextFileHandler();
      rmSync(tmpHome, { recursive: true, force: true });
    }
  });

  it("mapview: blocked objects in Ion Nebula, denser non-overlapping zones, and zoom pointer math", async () => {
    const mapMod = (await import(
      pathToFileURL(joinPath(p, modDir, "mapview.js")).href
    )) as {
      ZONES: Record<string, { place: string; meaning: string }>;

      appZoom: () => number;
      toMap: (ev: { local_position: { x: number; y: number } }) => {
        lx: number;
        ly: number;
      };
      geo: () => {
        W: number;
        H: number;
        ox: number;
        oy: number;
        iw: number;
        ih: number;
        g: number;
        gh: number;
        lw: number;
      };
      packZones: (
        G: ReturnType<typeof mapMod.geo>,
        shown: Array<{
          key: string;
          zone: string;
          state: string;
          a: { name: string };
        }>,
      ) => boolean;
      blockedObjects: (
        t: Record<string, string>,
        G: ReturnType<typeof mapMod.geo>,
        list: Array<{
          x: {
            id: number;
            title: string;
            blocked_reason?: string;
            hold?: string | null;
          };
          p: { slug: string; name: string };
        }>,
      ) => unknown[];
    };

    expect(mapMod.ZONES.blocked?.place).toBe("Ion Nebula");
    expect(mapMod.ZONES.blocked?.meaning).toBe("Blocked · waits on you");
    expect(mapMod.ZONES.waiting?.place).toBe("Federation Space");
    expect(mapMod.ZONES.working?.place).toBe("Neutral Zone");
    expect(mapMod.ZONES.review?.place).toBe("Spacedock");
    expect(mapMod.ZONES.idle?.place).toBe("Mothball Yard");

    // Pointer conversion at 100%, 160%, and 60% zoom
    setZoom(1);
    expect(mapMod.appZoom()).toBe(1);
    const pt100 = mapMod.toMap({ local_position: { x: 500, y: 300 } });

    setZoom(1.6);
    expect(mapMod.appZoom()).toBe(1.6);
    const pt160 = mapMod.toMap({
      local_position: { x: 500 * 1.6, y: 300 * 1.6 },
    });
    expect(pt160.lx).toBeCloseTo(pt100.lx, 5);
    expect(pt160.ly).toBeCloseTo(pt100.ly, 5);

    setZoom(0.6);
    expect(mapMod.appZoom()).toBe(0.6);
    const pt60 = mapMod.toMap({
      local_position: { x: 500 * 0.6, y: 300 * 0.6 },
    });
    expect(pt60.lx).toBeCloseTo(pt100.lx, 5);
    expect(pt60.ly).toBeCloseTo(pt100.ly, 5);
    setZoom(1);

    // packZones assigns non-overlapping slotted positions in each zone
    const G = mapMod.geo();
    const ships = Array.from({ length: 12 }, (_, i) => ({
      key: `p/s-${i}`,
      zone: i < 4 ? "working" : i < 8 ? "waiting" : "idle",
      state: i < 4 ? "working" : i < 8 ? "waiting" : "stopped",
      a: { name: `ship-${i}` },
    }));
    mapMod.packZones(G, ships);
    const mapState = (
      globalThis as unknown as {
        __fvMap?: {
          pos: Record<string, { u: number; v: number; hidden: boolean }>;
        };
      }
    ).__fvMap;
    expect(mapState).toBeDefined();
    for (let i = 0; i < ships.length; i++) {
      const pi = mapState?.pos[ships[i]?.key ?? ""];
      expect(pi).toBeDefined();
      expect(pi?.hidden).toBe(false);
      for (let j = i + 1; j < ships.length; j++) {
        if (ships[i]?.zone !== ships[j]?.zone) continue;
        const pj = mapState?.pos[ships[j]?.key ?? ""];
        const dx = ((pi?.u ?? 0) - (pj?.u ?? 0)) * G.iw;
        const dy = ((pi?.v ?? 0) - (pj?.v ?? 0)) * G.ih;
        expect(Math.hypot(dx, dy)).toBeGreaterThan(40);
      }
    }

    // blockedObjects renders one Ion Nebula object per blocked task
    const objs = mapMod.blockedObjects(
      { surface: "#111", border: "#333", foreground: "#fff", muted: "#aaa" },
      G,
      [
        {
          x: {
            id: 10,
            title: "Approve schema",
            blocked_reason: "Needs human sign-off",
          },
          p: { slug: "p1", name: "Alpha" },
        },
        {
          x: {
            id: 11,
            title: "Choose CDN",
            hold: "fm-hold-v1:dGVzdA==",
          },
          p: { slug: "herdr-fm-local-alpha", name: "Alpha" },
        },
      ],
    );
    expect(objs).toHaveLength(2);
  });

  it("decisions and artifacts: blocked plan tasks merge into decisions and render on planMap", async () => {
    const decMod = (await import(
      pathToFileURL(joinPath(p, modDir, "decisions.js")).href
    )) as {
      coveringDecision: (
        g: {
          project: string;
          items: Array<{
            key: string;
            title: string;
            options: string[];
            links: string[];
            held?: boolean;
          }>;
        },
        x: { id: string; title: string },
      ) => { key: string } | null;
      build: (projects: unknown[]) => Array<{
        project: string;
        waiting: number;
        items: Array<{ key: string; also: unknown[] }>;
        plan: Array<{ x: { id: string } }>;
      }>;
      openDecisionCount: (projects: unknown[]) => number;
    };
    const artMod = (await import(
      pathToFileURL(joinPath(p, modDir, "artifacts.js")).href
    )) as {
      planTree: (
        t: Record<string, string>,
        items: unknown[],
        ns: string,
      ) => unknown;
      planMap: (
        t: Record<string, string>,
        items: unknown[],
        ns: string,
        labels?: Record<string, string> | null,
        W?: number,
        extra?: { held?: unknown[]; readAt?: string; src?: string } | null,
      ) => unknown;
    };

    const decGroup = {
      project: "Alpha",
      items: [
        {
          key: "D1",
          title: "Choose storage backend for Alpha",
          options: ["SQLite", "Postgres"],
          links: ["E1.T1"],
        },
      ],
    };

    // coveringDecision matches explicit links and word overlap, and returns null for unrelated tasks
    expect(
      decMod.coveringDecision(decGroup, {
        id: "E1.T1",
        title: "Storage selection",
      })?.key,
    ).toBe("D1");
    expect(
      decMod.coveringDecision(decGroup, {
        id: "E1.T9",
        title: "Choose storage backend",
      })?.key,
    ).toBe("D1");
    expect(
      decMod.coveringDecision(decGroup, {
        id: "E1.T2",
        title: "Staging token credentials",
      }),
    ).toBeNull();

    // build() and openDecisionCount() include blocked plan tasks not covered by a decision file
    const gState = (
      globalThis as unknown as {
        __fvDec3?: { raw: unknown[] };
      }
    ).__fvDec3;
    if (gState) {
      gState.raw = [
        {
          project: "Alpha",
          h: { machine: null, home: "/tmp/fm" },
          source: "plan",
          tasks: [],
          items: [
            {
              project: "Alpha",
              key: "D1",
              title: "Choose storage backend",
              options: ["SQLite", "Postgres"],
              recommended: true,
              blocking: true,
              note: "",
              why: "",
              answer: null,
              links: ["E1.T1"],
            },
          ],
        },
      ];
    }
    const projects = [
      {
        slug: "herdr-fm-local-alpha",
        name: "Alpha",
        dir: "/repos/Alpha",
        fm: true,
        tasks: [
          {
            id: "E1.T1",
            title: "Choose storage backend",
            status: "blocked",
            blocked_reason: "SQLite vs Postgres",
          },
          {
            id: "E1.T2",
            // Outward work: a blocked task with only the fixed options is not listed (task P10.SS1.SH1.T74).
            title: "Release staging token credentials",
            status: "blocked",
            blocked_reason: "Need staging token",
          },
        ],
      },
    ];
    const groups = decMod.build(projects);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.waiting).toBe(2);
    expect(groups[0]?.items[0]?.also).toHaveLength(1);
    expect(groups[0]?.plan.map((it) => it.x.id)).toEqual(["E1.T2"]);
    expect(decMod.openDecisionCount(projects)).toBe(2);
    if (gState) gState.raw = [];

    // planTree and planMap render 5-level and 2-level trees with blocked targets and held items
    const fiveLevel = [
      { id: "P1", level: "epic", parent: null, title: "Core", status: "doing" },
      {
        id: "P1.SS1",
        level: "feature",
        parent: "P1",
        title: "Auth",
        status: "blocked",
      },
      {
        id: "P1.SS1.SH1",
        level: "sprint",
        parent: "P1.SS1",
        title: "OAuth",
        status: "blocked",
      },
      {
        id: "P1.SS1.SH1.T1",
        level: "task",
        parent: "P1.SS1.SH1",
        title: "Need OAuth client ID",
        status: "blocked",
      },
    ];
    const twoLevel = [
      {
        id: "E1",
        level: "epic",
        parent: null,
        title: "Launch",
        status: "doing",
      },
      {
        id: "E1.T1",
        level: "task",
        parent: "E1",
        title: "Upload static build",
        status: "blocked",
      },
    ];
    const tStub = {
      foreground: "#fff",
      muted: "#aaa",
      dim: "#666",
      surface: "#111",
      raised: "#222",
      border: "#333",
      hover: "#444",
      accent: "#58a6ff",
      selected: "#223",
    };
    expect(artMod.planTree(tStub, fiveLevel, "test-tree")).toBeDefined();
    expect(
      artMod.planMap(tStub, fiveLevel, "test-map-5", null, 1000, {
        held: [
          {
            x: { id: "h1", title: "Held decision" },
            p: { slug: "herdr-fm-local-alpha", name: "Alpha" },
          },
        ],
        readAt: "09:15:00",
        src: "Alpha's plan",
      }),
    ).toBeDefined();
    expect(
      artMod.planMap(tStub, twoLevel, "test-map-2", null, 900),
    ).toBeDefined();
  });
});
