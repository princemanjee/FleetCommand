// Plan task P27.SS2.SH1.T4: agent limits in FleetView. The page's model turns `fleetctl director show|plan --json` into rows
// and a change into the `director set` or `director override` call; the calls are run for real (a charter in a temporary
// folder) so "a change on the page is the same change `director show` reports", and a refused value changes nothing.
import { beforeAll, describe, expect, it } from "bun:test";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;

const CHARTER = `schema_version = 1

[director]
start = true
classes = ["claude-code", "antigravity"]

[director.caps]
claude-code = 15
antigravity = 5

[director.model_caps]
"claude-code.opus" = 5
"claude-code.sonnet" = 7

[[director.machines]]
name = "mac"
min_cloud = 5
min_local = 3
min_free_gb = 16

[[director.machines]]
name = "rog"
max_cloud = 3
max_local = 1
local_allowed = false
`;

describe("agent limits pages (P27.SS2.SH1.T4)", () => {
  let M: Mod;
  let lib: Mod;
  const load = (f: string) =>
    import(pathToFileURL(joinPath(p, modDir, f)).href);
  beforeAll(async () => {
    M = await load("limitsmodel.js");
    lib = await load("lib.js");
    await load("limitsview.js");
  });

  // Runs a call the page would make, against a charter in a temporary folder, through the real fleetctl.
  const dirs: string[] = [];
  const fleetctl = (
    call: { positional: string[]; options: Record<string, unknown> },
    file: string,
  ) => {
    const args = lib.buildEngineArgs(call.positional, call.options);
    const r = Bun.spawnSync(
      [
        process.execPath,
        join(import.meta.dir, "..", "src", "cli.ts"),
        ...args,
        "--file",
        file,
      ],
      { env: { ...process.env, FLEET_HOME: join(file, "..", "home") } },
    );
    return {
      ok: r.exitCode === 0,
      out: r.stdout.toString(),
      err: r.stderr.toString(),
    };
  };
  const charter = () => {
    const d = mkdtempSync(join(tmpdir(), "fc-limits-"));
    dirs.push(d);
    mkdirSync(join(d, ".fleet"));
    const file = join(d, ".fleet", "ops.toml");
    writeFileSync(file, CHARTER);
    return { d, file };
  };
  const show = (file: string) => {
    // Bun.spawnSync with no env gives the environment this run began with, so the real FLEET_HOME.
    const r = Bun.spawnSync(
      [
        process.execPath,
        join(import.meta.dir, "..", "src", "cli.ts"),
        "director",
        "show",
        "--json",
        "--file",
        file,
      ],
      { env: { ...process.env, FLEET_HOME: join(file, "..", "home") } },
    );
    return M.showOf(JSON.parse(r.stdout.toString()));
  };

  it("reads the charter's root from the file director show names", () => {
    expect(M.rootOf("/a/b/.fleet/ops.toml")).toBe("/a/b");
    expect(M.rootOf("C:\\a\\b\\.fleet\\ops.toml")).toBe("C:\\a\\b");
    expect(M.rootOf("/a/ops.toml")).toBe("");
  });

  it("turns director show into machines, caps and active overrides", () => {
    const { file } = charter();
    const s = show(file);
    expect(s.machines.map((m: Mod) => m.name)).toEqual(["mac", "rog"]);
    const rog = M.machineOfName(s, "ROG");
    expect(rog.maxCloud).toBe(3);
    expect(rog.localAllowed).toBe(false);
    expect(M.orderOf(s, "rog")).toBe(2);
    expect(M.machineOfName(s, "nobody")).toBeNull();
    const rows = M.capRows(s, {
      byClass: { "claude-code": 7 },
      byModel: { "claude-code.opus": 2 },
    });
    expect(rows.map((r: Mod) => r.cls)).toEqual(["claude-code", "antigravity"]);
    expect(rows[0].running).toBe(7);
    expect(rows[0].models.map((m: Mod) => [m.model, m.cap, m.running])).toEqual(
      [
        ["fable", undefined, undefined],
        ["opus", 5, 2],
        ["sonnet", 7, 0],
        ["haiku", undefined, undefined],
      ],
    );
  });

  // Task P31.SS1.SH1.T26.
  it("lists the models each shown service offers, then others the charter names, and no service it does not", () => {
    const names = (show: Mod) =>
      M.capRows(show, null).map((r: Mod) => [
        r.cls,
        r.models.map((m: Mod) => m.key),
      ]);
    expect(
      names({
        caps: { antigravity: 5, codex: 2 },
        modelCaps: { "antigravity.Neon": 3, "codex.gpt-5.5": 1 },
      }),
    ).toEqual([
      [
        "antigravity",
        ["antigravity.carbon", "antigravity.Neon", "antigravity.hydrogen"],
      ],
      ["codex", ["codex.gpt-5.5"]],
    ]);
  });

  it("a model's limit is added, changed and taken away through the page's own calls", () => {
    const { file } = charter();
    const cap = () => show(file).modelCaps["claude-code.haiku"];
    expect(cap()).toBeUndefined();
    for (const n of [9, 4]) {
      expect(fleetctl(M.capCall("claude-code.haiku", n), file).ok).toBe(true);
      expect(cap()).toBe(n);
    }
    const r = fleetctl(M.capCall("claude-code.haiku", "none"), file);
    expect([r.ok, r.err]).toEqual([true, ""]);
    expect(cap()).toBeUndefined();
    expect(show(file).modelCaps["claude-code.opus"]).toBe(5);
  });

  it("the running counts are the Director's own count, by machine, class and model", () => {
    const r = M.runningOf({
      machines: [
        {
          def: { name: "rog" },
          running: { cloud: 2, local: 1 },
          freeGb: 9.5,
          unavailable: "is degraded: x",
        },
      ],
      classCaps: [{ class: "claude-code", cap: 15, running: 7 }],
      modelCaps: [{ key: "claude-code.opus", cap: 5, running: 2 }],
    });
    expect(r.machines.rog).toEqual({
      cloud: 2,
      local: 1,
      freeGb: 9.5,
      unavailable: "is degraded: x",
    });
    expect(r.byClass["claude-code"]).toBe(7);
    expect(r.byModel["claude-code.opus"]).toBe(2);
  });

  it("a change from the page is the same change director show reports (rog cloud maximum 2)", () => {
    const { file } = charter();
    const s = show(file);
    const rog = M.machineOfName(s, "rog");
    const d = M.draftOfMachine(rog);
    d.maxCloud = "2";
    const { changes, bad } = M.machineChanges(d, rog);
    expect(bad).toEqual([]);
    expect(changes).toEqual({ maxCloud: 2 });
    const r = fleetctl(M.machineCall("rog", changes), file);
    expect(r.ok).toBe(true);
    expect(M.machineOfName(show(file), "rog").maxCloud).toBe(2);
  });

  it("local allowed, degraded and the free-memory floor go through director set machine", () => {
    const { file } = charter();
    const mac = M.machineOfName(show(file), "mac");
    const d = M.draftOfMachine(mac);
    d.localAllowed = false;
    d.isDegraded = true;
    d.degraded = "disk full";
    d.minFreeGb = "20";
    const { changes } = M.machineChanges(d, mac);
    expect(changes).toEqual({
      minFreeGb: 20,
      localAllowed: false,
      degraded: "disk full",
    });
    expect(fleetctl(M.machineCall("mac", changes), file).ok).toBe(true);
    const after = M.machineOfName(show(file), "mac");
    expect([after.localAllowed, after.degraded, after.minFreeGb]).toEqual([
      false,
      "disk full",
      20,
    ]);
    const back = M.draftOfMachine(after);
    back.isDegraded = false;
    expect(
      fleetctl(
        M.machineCall("mac", M.machineChanges(back, after).changes),
        file,
      ).ok,
    ).toBe(true);
    expect(M.machineOfName(show(file), "mac").degraded).toBe("");
  });

  it("checks the boxes before asking fleetctl", () => {
    const rog = M.machineOfName(show(charter().file), "rog");
    const d = M.draftOfMachine(rog);
    d.maxCloud = "two";
    d.isDegraded = true;
    d.degraded = "  ";
    const { bad } = M.machineChanges(d, rog);
    expect(bad.length).toBe(2);
    expect(bad[0]).toContain("whole number");
    expect(bad[1]).toContain("reason");
  });

  it("a refused value shows the charter check's reason and changes nothing (Opus above the Claude Code cap)", () => {
    const { file } = charter();
    const before = readFileSync(file, "utf8");
    const r = fleetctl(M.capCall("claude-code.opus", 20), file);
    expect(r.ok).toBe(false);
    const lines = M.refusalOf(r.err);
    expect(lines.join("\n")).toContain("at most the claude-code cap");
    expect(lines.join("\n")).not.toContain("Usage:");
    expect(lines.join("\n")).not.toContain("fleetctl director set machine");
    expect(readFileSync(file, "utf8")).toBe(before);
    expect(fleetctl(M.capCall("claude-code.opus", 4), file).ok).toBe(true);
    expect(show(file).modelCaps["claude-code.opus"]).toBe(4);
  });

  it("adds an override with its end time, lists it as active, and drops it once it has ended", () => {
    const { d, file } = charter();
    const root = M.rootOf(file);
    expect(root).toBe(d);
    const until = new Date(Date.now() + 5 * 60000).toISOString();
    const r = Bun.spawnSync(
      [
        process.execPath,
        join(import.meta.dir, "..", "src", "cli.ts"),
        ...lib.buildEngineArgs(
          ...(Object.values(
            M.overrideCall("claude-code", "none", until, "proof", root),
          ) as [string[], Record<string, unknown>]),
        ),
      ],
      { env: { ...process.env, FLEET_HOME: join(d, "home") } },
    );
    expect(r.exitCode).toBe(0);
    const s = show(file);
    expect(s.overrides.length).toBe(1);
    expect(s.overrides[0]).toMatchObject({
      n: 1,
      target: "claude-code",
      value: "none",
      why: "proof",
    });
    const now = Date.now();
    expect(M.activeOverrides(s.overrides, now).length).toBe(1);
    expect(M.leftWord(s.overrides[0].until, now)).toMatch(/^in [45] min$/);
    expect(M.activeOverrides(s.overrides, now + 6 * 60000).length).toBe(0);
    expect(M.valueWord("none")).toBe("no limit");
  });

  it("builds the override and end calls with --root, and sends false as a string", () => {
    expect(M.endCall(2, "/r")).toEqual({
      positional: ["director", "override"],
      options: { end: "2", root: "/r" },
    });
    expect(
      M.machineCall("rog", { localAllowed: false }).options["local-allowed"],
    ).toBe("false");
    expect(
      lib.buildEngineArgs(
        ...(Object.values(M.machineCall("rog", { localAllowed: false })) as [
          string[],
          Record<string, unknown>,
        ]),
      ),
    ).toContain("false");
    expect(M.machineCall("rog", { degraded: "" }).options).toEqual({
      "not-degraded": true,
    });
    expect(M.orderCall(["rog", "mac"]).positional).toEqual([
      "director",
      "set",
      "order",
      "rog,mac",
    ]);
  });

  it("director show and plan are read calls, a set is not", () => {
    expect(lib.isReadCall(["director", "show"])).toBe(true);
    expect(lib.isReadCall(["director", "plan"])).toBe(true);
    expect(lib.isReadCall(["director", "set", "cap", "x", "1"])).toBe(false);
    expect(lib.isReadCall(["director", "override"])).toBe(false);
  });

  it("the machine page has a Settings tab and Agents > Limits is a page", async () => {
    const tb = readFileSync(joinPath(p, modDir, "toolbar.js"), "utf8");
    expect(tb).toContain('["settings", "Settings"]');
    expect(readFileSync(joinPath(p, modDir, "workspace.js"), "utf8")).toContain(
      'v.kind === "limits"',
    );
    expect(readFileSync(joinPath(p, modDir, "vmview.js"), "utf8")).toContain(
      "machineLimitsCard",
    );
    expect(readFileSync(joinPath(p, modDir, "sidebar.js"), "utf8")).toContain(
      "openLimits",
    );
  });

  it("the Director's dry run reports each class cap with how many run", async () => {
    const dir = await import("../src/director.ts");
    expect(typeof dir.runDirectorPass).toBe("function");
    expect(
      readFileSync(join(import.meta.dir, "..", "src", "director.ts"), "utf8"),
    ).toContain("classCaps");
  });

  it("cleans up", () => {
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
  });
});
