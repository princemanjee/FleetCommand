// Bug B47 (task P10.SS1.SH1.T61): the owner, 4 Dec 2026: "im still seeing varying numbers on the dashboard
// between mac and PC". Running the view code on both machines' live `screen fleet --snapshots` found two
// causes in fleetctl's fleet-wide read:
//  1. A spacedock of this machine came without `planAt` (only another fleet's, read through `screen
//     snapshot`, had it). For a project held on both machines the newer-copy rule (lib.js newerCopy) then
//     always picked the other machine's copy: the PC counted the Mac's StartupGenerator tasks and the Mac
//     counted the PC's. Two copies that differ give two sets of numbers.
//  2. A member reached through another machine (the fc-* containers behind the Mac) was read as if this
//     core knew it: every read failed (machine_unknown), so the PC listed 34 spacedocks and the Mac 40.
// These tests fail on the code before the fix.
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { FleetListing } from "../src/fleets.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import { hcRemote, type Remote, runScreenFleet } from "../src/screen-fleet.ts";
import { planWrittenAt } from "../src/screen-snapshot.ts";
import { getVersion } from "../src/version.ts";
import {
  resetSharedStore,
  setExecHandler,
  setTerminalsList,
} from "./herdr-mod-mock.ts";

setDefaultTimeout(60_000);
const V = getVersion();
const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");

// ------------------------------------------------------------ two copies of one project
let tmp = "";
let PC_DOCK = "";
let MAC_DOCK = "";
const item = (
  id: string,
  level: string,
  parent: string | null,
  status = "doing",
) => ({
  id,
  level,
  parent,
  title: `${id} title`,
  status,
  desc: "",
});
const planOf = (t1: string, t2: string) => [
  item("P1", "epic", null),
  item("P1.SS1", "feature", "P1"),
  item("P1.SS1.SH1", "sprint", "P1.SS1"),
  item("P1.SS1.SH1.T1", "task", "P1.SS1.SH1", t1),
  item("P1.SS1.SH1.T2", "task", "P1.SS1.SH1", t2),
];
const PLANS: Record<string, unknown[]> = {};
function dock(name: string, plan: unknown[], mtime: Date): string {
  const root = join(tmp, name, "Orchard");
  mkdirSync(join(root, ".fleet", "ledger"), { recursive: true });
  const file = join(root, ".fleet", "ledger", "plan.json");
  writeFileSync(file, JSON.stringify(plan));
  utimesSync(file, mtime, mtime);
  PLANS[root] = plan;
  return root;
}
beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), "b47-"));
  // The PC's copy was written last: T1 done, T2 in review. The Mac's older copy: T1 blocked, T2 blocked.
  PC_DOCK = dock(
    "pc",
    planOf("done", "review"),
    new Date("2026-12-04T20:00:00Z"),
  );
  MAC_DOCK = dock(
    "mac",
    planOf("blocked", "blocked"),
    new Date("2026-11-25T08:00:00Z"),
  );
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

// One machine's `fleetctl` commands for its own spacedock (what io.run answers in this process).
const runFor =
  (root: string) =>
  async (args: string[], out: (l: string) => void): Promise<number> => {
    if (args[0] === "spacedock" && args[1] === "ls")
      out(JSON.stringify([{ name: "Orchard", path: root }]));
    else if (args[0] === "plan" && args[1] === "list")
      out(
        JSON.stringify(PLANS[args[args.indexOf("--root") + 1] as string] ?? []),
      );
    else if (args[0] === "bearings")
      out(JSON.stringify({ decisions: [], answered: [], work: [] }));
    else out("[]");
    return 0;
  };
// The other machine as herdr-core reaches it: its own `screen snapshot` gives planAt (screen-snapshot.ts).
const remoteFor = (name: string, root: string): Remote => ({
  listing: async () =>
    ({
      fleets: [
        {
          name: "local",
          local: true,
          version: V,
          reachable: true,
          compatible: true,
        },
        { name, local: false, version: V, reachable: true, compatible: true },
      ],
      unreachable: [],
    }) as unknown as FleetListing,
  run: async (_fleet, args) => {
    if (args[0] === "spacedock")
      return {
        code: 0,
        stdout: JSON.stringify([{ name: "Orchard", path: root }]),
        stderr: "",
      };
    if (args[0] === "bearings")
      return {
        code: 0,
        stdout: JSON.stringify({ decisions: [], answered: [], work: [] }),
        stderr: "",
      };
    if (args[0] === "screen" && args[1] === "snapshot")
      return {
        code: 0,
        stdout: JSON.stringify({
          plan: PLANS[root],
          show: {},
          agents: [],
          ships: [],
          berths: [],
          holds: [],
          health: null,
          reservations: [],
          events: [],
          planAt: planWrittenAt(root),
        }),
        stderr: "",
      };
    return { code: 0, stdout: "[]", stderr: "" };
  },
  terminals: async () => [],
  close: () => {},
});
async function screenFleet(
  local: string,
  otherName: string,
  otherRoot: string,
): Promise<Record<string, unknown>> {
  const lines: string[] = [];
  const code = await runScreenFleet(
    ["--snapshots", "--json"],
    { run: runFor(local), out: (l) => lines.push(l), err: () => {} },
    remoteFor(otherName, otherRoot),
  );
  expect(code).toBe(0);
  return JSON.parse(lines.join("\n"));
}

describe("bug B47: the PC's window and the Mac's show the same numbers", () => {
  test("this machine's spacedock snapshot says when its plan was written, as another fleet's does", async () => {
    const j = (await screenFleet(PC_DOCK, "mac", MAC_DOCK)) as {
      snapshots: Record<string, Record<string, { planAt?: unknown }>>;
    };
    expect(j.snapshots.local?.[PC_DOCK]?.planAt).toBe(planWrittenAt(PC_DOCK));
    expect(j.snapshots.mac?.[MAC_DOCK]?.planAt).toBe(planWrittenAt(MAC_DOCK));
  });

  test("one project held on both machines: both windows count the copy written last", async () => {
    const dir = join(import.meta.dir, "..", "mods", "fleet-view");
    const lib = await import(pathToFileURL(join(dir, "lib.js")).href);
    const sel = await import(pathToFileURL(join(dir, "fleetsel.js")).href);
    const view = async (j: Record<string, unknown>) => {
      resetSharedStore();
      (globalThis as { __fvStoreReset?: () => void }).__fvStoreReset?.();
      setTerminalsList([]);
      setExecHandler(
        async (_c: string, args: string[] = []) => {
          if (args.includes("screen") && args.includes("fleet"))
            return { code: 0, stdout: JSON.stringify(j), stderr: "" };
          if (args[0] === "fleet" && args[1] === "ls")
            return { code: 0, stdout: JSON.stringify(j.fleets), stderr: "" };
          return { code: 1, stdout: "", stderr: "" };
        },
        // biome-ignore lint/suspicious/noExplicitAny: the mock's options
        { raw: true } as any,
      );
      await sel.loadFleetChoices(true);
      const projects = [];
      for (const p of await lib.listAllProjects())
        projects.push({ ...p, ...(await lib.loadProject(p.slug)) });
      const t = lib.taskSets(projects);
      return {
        spacedocks: projects.length,
        open: t.open,
        blocked: t.blocked.length,
        review: t.review.length,
      };
    };
    const pc = await view(
      await screenFleet(PC_DOCK, "macstudios-mac-studio", MAC_DOCK),
    );
    const mac = await view(
      await screenFleet(MAC_DOCK, "prince-desktop", PC_DOCK),
    );
    expect(mac).toEqual(pc);
    // The PC's copy is the newer one: T1 done, T2 in review.
    expect(pc).toEqual({ spacedocks: 2, open: 1, blocked: 0, review: 1 });
  });

  test("Machines online: a member reached through another machine is a machine on both windows", async () => {
    const dir = join(import.meta.dir, "..", "mods", "fleet-view");
    const lib = await import(pathToFileURL(join(dir, "lib.js")).href);
    const machines = async (j: Record<string, unknown>) => {
      resetSharedStore();
      (globalThis as { __fvStoreReset?: () => void }).__fvStoreReset?.();
      setExecHandler(
        async (_c: string, args: string[] = []) =>
          args.includes("screen") && args.includes("fleet")
            ? { code: 0, stdout: JSON.stringify(j), stderr: "" }
            : { code: 1, stdout: "", stderr: "" },
        // biome-ignore lint/suspicious/noExplicitAny: the mock's options
        { raw: true } as any,
      );
      const list = await lib.loadMachines();
      // What the status bar measured on each machine: every machine it probes answered.
      const stats = {
        windows: { ok: true },
        macos: { ok: true },
        mac: { ok: true },
        pc: { ok: true },
        "fc-a": { ok: true },
      };
      return {
        all: list.length,
        online: list.filter((m: unknown) => lib.machineOnline(m, stats)).length,
      };
    };
    const fleet = (name: string, extra = {}) => ({
      name,
      local: false,
      version: V,
      reachable: true,
      compatible: true,
      ...extra,
    });
    const base = { groups: [], snapshots: {}, terminals: [] };
    // The PC's core holds the Mac (and rog, off); the container fc-a is reached through the Mac.
    const pc = await machines({
      ...base,
      here: { name: "windows", host: "PC", os: "Windows" },
      sectors: {
        machines: [
          { name: "mac", state: "connected" },
          { name: "rog", state: "unreachable" },
        ],
      },
      fleets: {
        fleets: [
          {
            name: "local",
            local: true,
            version: V,
            reachable: true,
            compatible: true,
          },
          fleet("mac"),
          fleet("fc-a", { via: "mac" }),
        ],
        unreachable: [{ name: "rog", reason: "sector is unreachable" }],
      },
    });
    // The Mac's core holds the PC, rog and fc-a itself.
    const mac = await machines({
      ...base,
      here: { name: "macos", host: "Mac", os: "macOS" },
      sectors: {
        machines: [
          { name: "pc", state: "connected" },
          { name: "rog", state: "unreachable" },
          { name: "fc-a", state: "connected" },
        ],
      },
      fleets: {
        fleets: [
          {
            name: "local",
            local: true,
            version: V,
            reachable: true,
            compatible: true,
          },
          fleet("pc"),
          fleet("fc-a"),
        ],
        unreachable: [{ name: "rog", reason: "sector is unreachable" }],
      },
    });
    expect(pc).toEqual(mac);
    // This machine, the other one, rog and fc-a; fc-a is online on both (through the Mac on the PC).
    expect(pc.all).toBe(4);
  });

  test("a member reached through another machine is read through that machine, as --fleet does", async () => {
    const execs: { on: string; argv: string[] }[] = [];
    const session: HcSession = {
      request: async (method: string, params?: unknown) => {
        const p = (params ?? {}) as {
          on?: string;
          argv?: string[];
          line?: string;
        };
        if (method === "hello") return { generation: 1 };
        if (method === "machine.list")
          return {
            machines: [
              {
                host: "mac",
                id: "mac",
                name: "mac",
                state: "connected",
                target: "mac",
              },
            ],
          };
        if (method === "machine.exec") {
          // This core knows the Mac only; the container behind it is not one of its machines.
          if (p.on !== "mac")
            throw new Error(
              `JSON-RPC error -32000 (machine_unknown): unknown machine "${p.on}"`,
            );
          execs.push({ on: p.on, argv: p.argv ?? [] });
          const out =
            p.argv?.[1] === "--version"
              ? `${V}\n`
              : '[{"name":"FleetCommand","path":"/srv/vm/FleetCommand"}]';
          return {
            code: 0,
            signal: null,
            ms: 1,
            stdout: b64(out),
            stderr: b64(""),
            timed_out: false,
            truncated: false,
          };
        }
        throw new Error(`unexpected ${method}`);
      },
      close: () => {},
    };
    const listing = {
      fleets: [
        {
          name: "local",
          local: true,
          version: V,
          reachable: true,
          compatible: true,
        },
        {
          name: "mac",
          local: false,
          version: V,
          reachable: true,
          compatible: true,
        },
        {
          name: "fc-arch",
          local: false,
          version: V,
          reachable: true,
          compatible: true,
          via: "mac",
        },
      ],
      unreachable: [],
    } as unknown as FleetListing;
    const remote = hcRemote({
      connect: async () => session,
      version: V,
      listFleets: async () => listing,
    });
    try {
      await remote.listing();
      const r = await remote.run("fc-arch", ["spacedock", "ls", "--json"]);
      expect(r.stderr).toBe("");
      expect(r.code).toBe(0);
      expect(JSON.parse(r.stdout)).toEqual([
        { name: "FleetCommand", path: "/srv/vm/FleetCommand" },
      ]);
    } finally {
      remote.close();
    }
    // Run on the Mac by the Mac's own fleetctl, which reaches the container (fleets.ts runInFleet does the same).
    const last = execs.at(-1);
    expect(last?.on).toBe("mac");
    expect(last?.argv.slice(1)).toEqual([
      "--fleet",
      "fc-arch",
      "spacedock",
      "ls",
      "--json",
    ]);
  });
});
