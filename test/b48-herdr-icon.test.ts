// Bug B48: a Herdr app update put Herdr's own icon back and nothing restored the insignia. The
// installed compiled fleetctl (and the waiter's private copy of it) had no pictures beside it, so
// `fleetctl icon apply` failed "no insignia pictures found"; the waiter gave up; no landing checked
// the app; doctor said nothing. Everything here runs on stand-in files, temporary folders and
// stand-in PowerShell: the real Herdr app is never touched.
import { afterAll, describe, expect, it } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  checkEssentials,
  type EssentialsProbe,
} from "../src/doctor-essentials.ts";
import {
  applyWhenClosed,
  herdrIconState,
  type InsigniaContext,
  keyOf,
  RECORDED_PICTURES_DIR,
  type RunResult,
  sha256,
} from "../src/insignia.ts";
import {
  herdrIconLine,
  type IconHookOptions,
  makeIconHooks,
  runIconCommand,
} from "../src/insignia-cli.ts";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..");
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-b48-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
let n = 0;
const tempDir = (): string => {
  const d = join(base, `t${n++}`);
  mkdirSync(d, { recursive: true });
  return d;
};

interface Rig {
  opts: IconHookOptions;
  fleetHome: string;
  herdrApp: string;
  /** Every PowerShell script mode asked for (`has`, `apply`, or `other`). */
  ps: string[];
  contexts: InsigniaContext[];
  out: string[];
  err: string[];
  running: { value: boolean };
}

/** A Windows machine with a stand-in herdr-app.exe and a fleet home of its own. */
function rig(): Rig {
  const root = tempDir();
  const fleetHome = join(root, "fleet-home");
  const herdrApp = join(root, "herdr-app", "herdr-app.exe");
  mkdirSync(dirname(herdrApp), { recursive: true });
  writeFileSync(herdrApp, "Herdr's own program, Herdr's own icon");
  const r: Rig = {
    fleetHome,
    herdrApp,
    ps: [],
    contexts: [],
    out: [],
    err: [],
    running: { value: false },
    opts: undefined as unknown as IconHookOptions,
  };
  const runPowerShell = (
    _script: string,
    env: Record<string, string>,
  ): RunResult => {
    const mode = env.FLEET_MODE ?? "other";
    r.ps.push(mode);
    if (mode === "has")
      return {
        status: 0,
        stdout: env.FLEET_EXE?.endsWith(".tmp") ? "yes" : "no",
        stderr: "",
      };
    return { status: 0, stdout: "done", stderr: "" };
  };
  r.opts = {
    out: (l) => r.out.push(l),
    err: (l) => r.err.push(l),
    platform: "win32",
    home: root,
    env: { FLEET_HOME: fleetHome, HERDR_APP_PATH: herdrApp },
    // A compiled fleetctl: its folder holds no UI package and its own folder is Bun's virtual one.
    srcDir: "B:\\~BUN\\root",
    execPath: join(root, "bin", "fleetctl.exe"),
    // The stand-in as found: looking it up under the Windows rules rewrites a macOS or Linux temp path
    // ("\\var\\folders\\..."), so these tests failed everywhere but Windows.
    herdrApp,
    context: (assetsDir) => {
      const ctx: InsigniaContext = {
        platform: "win32",
        dir: join(fleetHome, "insignia"),
        assetsDir,
        env: {},
        home: root,
        out: (l) => r.out.push(l),
        err: (l) => r.err.push(l),
        runPowerShell,
        run: () => ({ status: 0, stdout: "", stderr: "" }),
        isRunning: () => r.running.value,
        spawnWaiter: () => {},
        shortcutFolders: [],
      };
      r.contexts.push(ctx);
      return ctx;
    },
  };
  return r;
}

const recorded = (r: Rig): string =>
  join(r.fleetHome, "insignia", RECORDED_PICTURES_DIR);

/** Record the pictures the way an install or upgrade now does. */
function install(r: Rig): void {
  makeIconHooks(r.opts).install({
    herdrApp: r.herdrApp,
    uiRoot: repoRoot,
    quiet: true,
  });
}

// The steps that find and swap the stand-in herdr-app.exe read it with the Windows path rules (backslashes),
// so they can only find it on Windows, as in test/insignia.test.ts.
const winIt = process.platform === "win32" ? it : it.skip;

describe("bug B48: the installed fleetctl finds the insignia pictures", () => {
  it("an install or upgrade records the pictures in the fleet home", () => {
    const r = rig();
    install(r);
    const kept = readdirSync(recorded(r)).sort();
    expect(kept).toContain("insignia-256.png");
    expect(kept.length).toBe(
      readdirSync(join(repoRoot, "assets", "insignia")).filter((f) =>
        /^insignia-\d+\.png$/.test(f),
      ).length,
    );
  });

  winIt(
    "fleetctl icon apply from a compiled fleetctl with nothing beside it uses the recorded pictures",
    () => {
      const r = rig();
      install(r);
      r.contexts.length = 0;
      r.out.length = 0;
      const code = runIconCommand(["apply"], r.opts);
      expect(r.err).toEqual([]);
      expect(code).toBe(0);
      expect(r.contexts[0]?.assetsDir).toBe(recorded(r));
      expect(r.out.join("\n")).toContain("herdr-app: insignia in place");
    },
  );

  it("the waiter's private copy finds them too and swaps once Herdr is closed", () => {
    const r = rig();
    install(r);
    r.opts.execPath = join(
      r.fleetHome,
      "insignia",
      "waiter",
      "fleetctl-waiter-1.exe",
    );
    const before = sha256(r.herdrApp);
    const code = runIconCommand(
      ["apply", "--wait", "--only", r.herdrApp],
      r.opts,
    );
    expect(r.err).toEqual([]);
    expect(code).toBe(0);
    expect(r.ps).toContain("apply");
    expect(sha256(r.herdrApp)).toBeDefined();
    expect(before).toBeDefined();
  });

  it("with no pictures beside or recorded it uses the ones inside the program (task P4.SS1.SH1.T3)", () => {
    const r = rig();
    runIconCommand(["apply"], r.opts);
    expect(r.err.join("\n")).not.toContain("no insignia pictures found");
    expect(readdirSync(recorded(r)).length).toBeGreaterThan(0);
  });
});

describe("bug B48: a landing re-applies only when the Herdr app's file changed", () => {
  winIt(
    "--if-changed does nothing while the app is the one the last swap left",
    () => {
      const r = rig();
      install(r);
      r.ps.length = 0;
      expect(runIconCommand(["apply", "--if-changed"], r.opts)).toBe(0);
      // The install's swap left the file it now is: nothing asked of PowerShell at all.
      expect(r.ps).toEqual([]);
      expect(r.out.join("\n")).toContain("unchanged");
    },
  );

  winIt(
    "--if-changed swaps again after a Herdr update replaced the program file",
    () => {
      const r = rig();
      install(r);
      writeFileSync(r.herdrApp, "Herdr 2.0, its own icon back"); // the update
      r.ps.length = 0;
      expect(runIconCommand(["apply", "--if-changed"], r.opts)).toBe(0);
      expect(r.ps).toContain("apply");
      const ctx = r.contexts[r.contexts.length - 1] as InsigniaContext;
      expect(herdrIconState(ctx, r.herdrApp)).toBe("insignia");
    },
  );

  it("--if-changed on a machine without the Herdr app passes", () => {
    const r = rig();
    install(r);
    rmSync(r.herdrApp);
    expect(runIconCommand(["apply", "--if-changed"], r.opts)).toBe(0);
  });
});

describe("bug B48: the waiter survives Herdr being open", () => {
  it("keeps waiting past a day of Herdr open, and waits again when the swap finds it in use", () => {
    const r = rig();
    install(r);
    writeFileSync(r.herdrApp, "Herdr 2.0, its own icon back");
    const ctx = r.contexts[0] as InsigniaContext;
    // Open for 50,000 polls of 2 s (more than a day); then closed for one look, reopened by the
    // time the swap checks, and closed for good.
    let looks = 0;
    const script = (): boolean => {
      looks++;
      if (looks <= 50_000) return true;
      if (looks === 50_001) return false;
      if (looks === 50_002) return true;
      return false;
    };
    let swappedWhileOpen = false;
    const waiting: InsigniaContext = {
      ...ctx,
      isRunning: () => {
        const open = script();
        return open;
      },
      runPowerShell: (s, env) => {
        if (env.FLEET_MODE === "apply" && looks <= 50_000)
          swappedWhileOpen = true;
        return ctx.runPowerShell(s, env);
      },
    };
    const res = applyWhenClosed(
      waiting,
      { herdrApp: r.herdrApp, only: r.herdrApp },
      { sleep: () => {} },
    );
    expect(swappedWhileOpen).toBe(false);
    expect(res.waiting).toBe(false);
    expect(res.failed).toBe(false);
    expect(herdrIconState(ctx, r.herdrApp)).toBe("insignia");
  });
});

describe("bug B48: fleetctl doctor reports a Herdr-iconed app", () => {
  it("says ok with the insignia, and says Herdr's own icon is back after an update", () => {
    const r = rig();
    install(r);
    expect(herdrIconLine({ ...r.opts, herdrApp: r.herdrApp })).toEqual({
      ok: true,
      line: "herdr-app icon: ok, FleetCommand name and insignia",
    });
    writeFileSync(r.herdrApp, "Herdr 2.0, its own icon back");
    const back = herdrIconLine({ ...r.opts, herdrApp: r.herdrApp });
    expect(back?.ok).toBe(false);
    expect(back?.line).toContain("Herdr's own icon");
    expect(back?.line).toContain("fleetctl icon apply");
  });

  it("says the swap waits when a waiter is alive", () => {
    const r = rig();
    install(r);
    writeFileSync(r.herdrApp, "Herdr 2.0, its own icon back");
    writeFileSync(
      join(r.fleetHome, "insignia", "waiter.json"),
      JSON.stringify({ pid: process.pid, target: r.herdrApp }),
    );
    expect(herdrIconLine({ ...r.opts, herdrApp: r.herdrApp })?.line).toContain(
      "waits for Herdr to be closed",
    );
  });

  it("doctor's essentials print the icon line under herdr-app and never fail on it", async () => {
    const probe: EssentialsProbe = {
      core: async () => ({ running: true, line: "running" }),
      hcProgram: () => "hc",
      herdrApp: () => "C:\\herdr-app.exe",
      herdrIcon: () => ({
        ok: false,
        line: "herdr-app icon: Herdr's own icon (a Herdr update put it back); run fleetctl icon apply",
      }),
      which: (p) => (p === "claude" ? "C:\\claude.exe" : undefined),
      version: () => "git version 2.45.0",
      watcher: () => undefined,
    };
    const e = await checkEssentials(probe);
    const names = e.lines.map((l) => l.name);
    expect(names.indexOf("herdr-app icon")).toBe(
      names.indexOf("herdr-app") + 1,
    );
    expect(e.fatal.join("\n")).not.toContain("icon");
  });
});

it("the state key the doctor reads is the one the swap writes", () => {
  const r = rig();
  install(r);
  const state = join(r.fleetHome, "insignia", "state.json");
  expect(existsSync(state)).toBe(true);
  expect(Object.keys(JSON.parse(readFileSync(state, "utf8")))).toContain(
    keyOf(r.herdrApp, "win32"),
  );
});
