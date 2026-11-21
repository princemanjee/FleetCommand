// Plan task 132 (V10): FleetView reads machines, secrets, locks, secret uses and per-spacedock
// files from fleetctl and the fleet home, never from the old HyperView ~/.herdr layout.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { hostname, tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  type ExecResult,
  resetSharedStore,
  setExecHandler,
} from "./herdr-mod-mock.ts";

interface Lib {
  fleetHome: () => string;
  primeFleetHome: () => Promise<void>;
  resetFleetHome: () => void;
  projectDir: (slug: string) => string;
  loadMachines: () => Promise<
    Array<{
      name: string;
      user: string;
      host: string;
      here?: boolean;
      local?: boolean;
      herdr?: boolean;
      state?: string;
    }>
  >;
  resetHere: () => void;
  loadSecrets: () => Promise<
    Array<{
      name: string;
      agents: string[];
      projects: string[];
      owned_by: string;
    }>
  >;
  loadLocks: () => Promise<Array<{ vm: string; owner: string }>>;
  loadSecretUses: () => Promise<Array<{ name: string }>>;
  herdrRelevant: (paths: string[]) => boolean;
}

const p = { platform: process.platform as Platform };
const root = joinPath(p, import.meta.dir, "..");
const cliPath = joinPath(p, root, "src", "cli.ts");
const modDir = joinPath(p, root, "mods", "fleet-view");

describe("fleet-view data comes from fleetctl and the fleet home (plan task 132, V10)", () => {
  let base: string;
  let fleetHome: string;
  let lib: Lib;
  const calls: string[][] = [];

  beforeAll(async () => {
    base = realpathSync(mkdtempSync(joinPath(p, tmpdir(), "fleetctl-t132-")));
    fleetHome = joinPath(p, base, "fleet");
    mkdirSync(fleetHome, { recursive: true });
    writeFileSync(
      joinPath(p, fleetHome, "secrets.json"),
      JSON.stringify([
        {
          name: "k1",
          kind: "token",
          owned_by: "fleet",
          shared_with: ["alice"],
          created_at: "2026-01-01T00:00:00Z",
        },
      ]),
    );
    writeFileSync(
      joinPath(p, fleetHome, "locks.json"),
      JSON.stringify([
        { vm: "rohan", owner: "alice", expires: "2999-01-01T00:00:00Z" },
      ]),
    );
    writeFileSync(
      joinPath(p, fleetHome, "secret-uses.jsonl"),
      `${JSON.stringify({ name: "k1", by: "alice" })}\n`,
    );
    resetSharedStore();
    setExecHandler(async (_cmd, args = []): Promise<ExecResult> => {
      calls.push(args);
      if (args[0] === "sector" && args[1] === "ls")
        return {
          code: 0,
          stdout: JSON.stringify({
            machines: [
              {
                name: "zed",
                target: "bob@zed.example",
                host: "zed",
                id: "2",
                state: "disconnected",
              },
              {
                name: "rohan",
                target: "ann@10.0.0.2",
                host: "rohan",
                id: "1",
                state: "connected",
              },
            ],
          }),
          stderr: "",
        };
      const r = spawnSync(process.execPath, [cliPath, ...args], {
        encoding: "utf8",
        env: { ...process.env, FLEET_HOME: fleetHome },
      });
      return { code: r.status ?? 1, stdout: r.stdout, stderr: r.stderr };
    });
    lib = (await import(
      pathToFileURL(joinPath(p, modDir, "lib.js")).href
    )) as Lib;
    lib.resetFleetHome();
    await lib.primeFleetHome();
  });

  afterAll(() => {
    lib.resetFleetHome();
    rmSync(base, { recursive: true, force: true });
  });

  it("asks fleetctl where the fleet home is", () => {
    expect(lib.fleetHome().toLowerCase()).toBe(
      fleetHome.replace(/\\/g, "/").toLowerCase(),
    );
  });

  it("lists the fleet's secrets from `secret list --json`", async () => {
    const list = await lib.loadSecrets();
    expect(list.map((s) => s.name)).toEqual(["k1"]);
    expect(list[0]?.agents).toEqual(["alice"]);
    expect(list[0]?.projects).toEqual([]);
    expect(list[0]?.owned_by).toBe("fleet");
  });

  it("lists every machine: this one first (`sector here`), then the core's (`sector ls`), sorted, with state", async () => {
    lib.resetHere();
    const list = await lib.loadMachines();
    // No fleet settings in this fleet home: this machine is named by its host name.
    expect(list.map((m) => m.name)).toEqual([hostname(), "rohan", "zed"]);
    expect(list[0]?.here).toBe(true);
    expect(list[0]?.local).toBe(true);
    expect(list[1]?.user).toBe("ann");
    expect(list[1]?.herdr).toBe(true);
    expect(list[1]?.state).toBe("connected");
    expect(list[2]?.user).toBe("bob");
    expect(list[2]?.state).toBe("disconnected");
  });

  it("reads locks and secret uses from the fleet home", async () => {
    expect((await lib.loadLocks()).map((l) => l.vm)).toEqual(["rohan"]);
    expect((await lib.loadSecretUses()).map((u) => u.name)).toEqual(["k1"]);
  });

  it("keeps per-spacedock files in the fleet home", () => {
    const dir = lib.projectDir("local:repo").replace(/\\/g, "/");
    expect(dir.toLowerCase().startsWith(lib.fleetHome().toLowerCase())).toBe(
      true,
    );
    expect(dir.endsWith("/local-repo")).toBe(true);
  });

  it("watches the fleet home: its data files count, berths and logs do not", () => {
    const h = lib.fleetHome();
    expect(lib.herdrRelevant([`${h}/secrets.json`])).toBe(true);
    expect(lib.herdrRelevant([`${h}/screen/projects/x/status.json`])).toBe(
      true,
    );
    expect(lib.herdrRelevant([`${h}/logs/run.log`])).toBe(false);
    expect(
      lib.herdrRelevant([`${h}/screen/projects/x/activity-cache.json`]),
    ).toBe(false);
  });

  it("no screen tells the user its data lives in ~/.herdr", () => {
    for (const f of readdirSync(modDir)) {
      if (!f.endsWith(".js") || f === "demo.js" || f === "maintenance.js")
        continue;
      const text = readFileSync(joinPath(p, modDir, f), "utf8");
      expect(`${f}: ${/~\/\.herdr|\/\.herdr`/.test(text)}`).toBe(`${f}: false`);
    }
  });
});
