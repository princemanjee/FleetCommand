// Plan task 99: verification results on Ship rows.
// Carries the latest verification result per task from the watcher's ledger records (nothing read
// from GitHub) and shows pass, running or failed on the Ship's row in the topology panel.
// The same command on macOS and Windows: bun test test/ship-verification.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import type { HcTransport } from "../src/herdr/client.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import { appendEvent } from "../src/ledger.ts";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  findItem,
  type Plan,
  readPlan,
  validatePlan,
} from "../src/plan-store.ts";
import { VERIFY_KIND, verifyItem } from "../src/pr-verify.ts";
import { launchShip } from "../src/ship.ts";
import {
  gatherLocalFleet,
  rollupShipVerification,
  runTopologyCommand,
  type TopologyFleet,
  verificationMark,
} from "../src/topology.ts";
import type { Exec } from "../src/verify-sectors.ts";
import { pairThisMachine } from "./sector-pair.ts";
import { runWatcher } from "../src/watcher.ts";
import "./herdr-mod-mock.ts";

setDefaultTimeout(120_000);

const plat = process.platform as Platform;
const p = { platform: plat };
const base = realpathSync(mkdtempSync(joinPath(p, tmpdir(), "fc-t99-")));
const fleetHome = joinPath(p, base, "home");
const savedFleetHome = process.env.FLEET_HOME;
process.env.FLEET_HOME = fleetHome;
afterAll(() => {
  if (savedFleetHome === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = savedFleetHome;
  rmSync(base, { recursive: true, force: true });
});

const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
const topoMod = await import(
  pathToFileURL(joinPath(p, modDir, "topologyview.js")).href
);
const libMod = await import(pathToFileURL(joinPath(p, modDir, "lib.js")).href);

const PR = "https://github.com/scratch/demo/pull/99";
const SHIP_ID = "P1.SS1.SH1";
const TASK_ID = "P1.SS1.SH1.T1";
const pair = pairThisMachine(fleetHome);
const localSector = pair.local;
const remoteSector = pair.remote;
const cfg = { machine: "peer", remotePath: "~/FleetCommand" };

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

let seq = 0;
async function scratchSpacedock(fh: string) {
  const dir = joinPath(p, base, `repo-${++seq}`);
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-b", "main");
  git(dir, "config", "user.email", "t@example.invalid");
  git(dir, "config", "user.name", "t");
  writeFileSync(joinPath(p, dir, "a.txt"), "a\n");
  git(dir, "add", "a.txt");
  git(dir, "commit", "-m", "first");
  commission(dir, { fleetHome: fh });
  writeFileSync(
    joinPath(p, dir, ".fleet", "ops.toml"),
    'schema_version = 1\n[merge]\npolicy = "squash"\n[verify]\ncheck = "step-one"\n',
  );
  const plan: Plan = {
    title: "t",
    project: "p",
    labels: {
      epic: "Planet",
      feature: "Space Station",
      sprint: "Ship",
      task: "Task",
      item: "Target",
    },
    items: [
      {
        id: "P1",
        level: "epic",
        parent: null,
        title: "Planet",
        status: "doing",
        desc: "",
      },
      {
        id: "P1.SS1",
        level: "feature",
        parent: "P1",
        title: "Station",
        status: "doing",
        desc: "",
      },
      {
        id: SHIP_ID,
        level: "sprint",
        parent: "P1.SS1",
        title: "Ship 1",
        status: "todo",
        desc: "",
      },
      {
        id: TASK_ID,
        level: "task",
        parent: SHIP_ID,
        title: "Scratch PR task",
        status: "review",
        desc: "",
        ref: 1,
        after: [],
        priority: "normal",
        pr: PR,
      },
    ],
  };
  writeFileSync(
    joinPath(p, dir, ".fleet", "ledger", "plan.json"),
    JSON.stringify(plan, null, 1),
  );
  await launchShip(dir, SHIP_ID);
  git(dir, "branch", `fleet/cmd/${TASK_ID}`, `fleet/ship/sprint-${SHIP_ID}`);
  return dir;
}

function fakeSession(): HcSession {
  const transport: HcTransport = {
    request: async (method: string) => {
      if (method === "hello") return { generation: 1 };
      if (method === "terminal.list") return { terminals: [] };
      if (method === "machine.list") return { machines: [] };
      throw new Error(`unexpected ${method}`);
    },
    close: () => {},
  } as unknown as HcTransport;
  return transport as unknown as HcSession;
}

describe("task verification schema and rollup", () => {
  test("validates verification stored on tasks in plan.json", () => {
    const plan: Plan = {
      title: "t",
      project: "p",
      labels: {
        epic: "Planet",
        feature: "Space Station",
        sprint: "Ship",
        task: "Task",
        item: "Target",
      },
      items: [
        {
          id: "P1",
          level: "epic",
          parent: null,
          title: "E",
          status: "doing",
          desc: "",
        },
        {
          id: "P1.SS1",
          level: "feature",
          parent: "P1",
          title: "F",
          status: "doing",
          desc: "",
        },
        {
          id: SHIP_ID,
          level: "sprint",
          parent: "P1.SS1",
          title: "S",
          status: "doing",
          desc: "",
        },
        {
          id: TASK_ID,
          level: "task",
          parent: SHIP_ID,
          title: "T",
          status: "review",
          desc: "",
          ref: 1,
          after: [],
          priority: "normal",
          verification: {
            head: "abc123",
            windows: "pass",
            macos: "fail",
            updated_at: "2026-11-20T00:00:00.000Z",
          },
        },
      ],
    };
    expect(validatePlan(plan)).toEqual([]);
    const bad = structuredClone(plan);
    (bad.items[3] as unknown as Record<string, unknown>).verification = {
      windows: "bogus",
      extra: true,
    };
    const errs = validatePlan(bad);
    expect(errs.some((e) => e.includes(".verification.extra"))).toBe(true);
    expect(errs.some((e) => e.includes(".verification.windows"))).toBe(true);
  });

  test("combines per-machine results into pass, running or failed", () => {
    expect(verificationMark("pass", "pass")).toBe("pass");
    expect(verificationMark("pass", "fail")).toBe("failed");
    expect(verificationMark("fail", "not-run")).toBe("failed");
    expect(verificationMark("running", "none")).toBe("running");
    expect(verificationMark("pass", "not-run")).toBe("running");

    expect(rollupShipVerification([])).toBeUndefined();
    expect(
      rollupShipVerification([
        { task: "T1", windows: "pass", macos: "pass", mark: "pass" },
        { task: "T2", windows: "pass", macos: "fail", mark: "failed" },
      ]),
    ).toEqual({
      mark: "failed",
      windows: "pass",
      macos: "fail",
      tasks: [
        { task: "T1", windows: "pass", macos: "pass", mark: "pass" },
        { task: "T2", windows: "pass", macos: "fail", mark: "failed" },
      ],
    });
  });
});

describe("verification results on Ship rows (plan task 99)", () => {
  test("running, failed and passed verifications of a scratch PR show on its Ship row", async () => {
    const fh = joinPath(p, base, `fh-${++seq}`);
    mkdirSync(fh, { recursive: true });
    pairThisMachine(fh);
    const repo = await scratchSpacedock(fh);
    const item = findItem(readPlan(repo) as Plan, TASK_ID);
    const head = git(repo, "rev-parse", `refs/heads/fleet/cmd/${TASK_ID}`);

    // While verification is in flight, the task and Ship row show `running`.
    let runningRow: ReturnType<typeof topoMod.topologyRows>[number] | undefined;
    let runningTaskState: string | undefined;
    const execFail: Exec = async (cmd, args, opts) => {
      if (cmd === "git") {
        const r = spawnSync("git", args, { cwd: opts?.cwd, encoding: "utf8" });
        return { code: r.status ?? 1, output: `${r.stdout}${r.stderr}` };
      }
      if (cmd === "hc") {
        if (args.includes("--version")) return { code: 0, output: "" };
        return { code: 0, output: "remote ok\n" };
      }
      // Mid-run on local sector: check stored task verification & Ship row mark.
      runningTaskState = findItem(readPlan(repo) as Plan, TASK_ID)
        .verification?.[localSector];
      const fleet = await gatherLocalFleet(null, { fleetHome: fh });
      runningRow = topoMod
        .topologyRows([fleet])
        .find((r: { kind: string }) => r.kind === "ship");
      return { code: 1, output: "check failed\n" };
    };

    await verifyItem(repo, item, {
      exec: execFail,
      config: cfg,
      fleetHome: fh,
    });

    expect(runningTaskState).toBe("running");
    expect(runningRow?.verify?.mark).toBe("running");
    expect(runningRow?.verify?.label).toBe("running");
    expect(runningRow?.verify?.color).toBe(libMod.WARN);

    // After the failing verification finishes, the task in plan.json carries the latest result.
    const stored = findItem(readPlan(repo) as Plan, TASK_ID).verification;
    expect(stored).toMatchObject({
      head,
      [localSector]: "fail",
      [remoteSector]: "pass",
    });

    // `plan show` displays the verification line.
    const showOut: string[] = [];
    expect(
      await main(
        ["plan", "show", TASK_ID, "--root", repo],
        (l) => showOut.push(l),
        () => {},
      ),
    ).toBe(0);
    expect(showOut.some((l) => l.startsWith("verification: "))).toBe(true);

    // `fleetctl topology --json` carries the failed verification on the Ship.
    const jsonOut: string[] = [];
    const code = await runTopologyCommand(["--json"], {
      out: (l) => jsonOut.push(l),
      err: () => {},
      connect: async () => fakeSession(),
      fleetHome: fh,
    });
    expect(code).toBe(0);
    const topo = JSON.parse(jsonOut[0] as string) as {
      fleets: TopologyFleet[];
    };
    const ship = topo.fleets[0]?.spacedocks[0]?.ships[0];
    expect(ship?.id).toBe(SHIP_ID);
    const stateOf = (s: string): "none" | "fail" | "pass" =>
      !pair.sectors.includes(s) ? "none" : s === localSector ? "fail" : "pass";
    const expectedWindows = stateOf("windows");
    const expectedMacos = stateOf("macos");
    const others = pair.sectors.filter((s) => s !== "windows" && s !== "macos");
    const othersPart =
      others.length === 0
        ? {}
        : { others: Object.fromEntries(others.map((s) => [s, stateOf(s)])) };
    expect(ship?.verification).toEqual({
      mark: "failed",
      windows: expectedWindows,
      macos: expectedMacos,
      ...othersPart,
      tasks: [
        {
          task: TASK_ID,
          head,
          windows: expectedWindows,
          macos: expectedMacos,
          ...othersPart,
          mark: "failed",
        },
      ],
    });

    // Plain-text `fleetctl topology` also names the failure on the Ship line.
    const textOut: string[] = [];
    expect(
      await runTopologyCommand([], {
        out: (l) => textOut.push(l),
        err: () => {},
        connect: async () => fakeSession(),
        fleetHome: fh,
      }),
    ).toBe(0);
    expect(textOut.join("\n")).toContain(`ship ${SHIP_ID}`);
    expect(textOut.join("\n")).toContain("verify:failed");

    // The topology panel shows `failed` in red with both machines' results on the Ship's row.
    const rows = topoMod.topologyRows(topo.fleets);
    const shipRow = rows.find((r: { kind: string }) => r.kind === "ship");
    expect(shipRow?.text).toBe(`Ship ${SHIP_ID}`);
    expect(shipRow?.verify).toMatchObject({
      mark: "failed",
      label: "failed",
      color: libMod.BAD,
      [localSector]: "fail",
      [remoteSector]: "pass",
    });
    for (const s of pair.sectors)
      expect(shipRow?.note).toContain(
        s === "windows" ? "Windows" : s === "macos" ? "macOS" : s,
      );
    expect(shipRow?.note).toContain("failed");

    // Rendering the topology view executes cleanly with the Ship verification mark.
    const rendered = topoMod.topologyView(
      {},
      { foreground: "#fff", dim: "#777" },
      { spawn: () => {}, notify: () => {} },
    );
    expect(rendered).toBeDefined();

    // A new commit on the branch that passes on both machines turns the Ship row to `pass`.
    git(repo, "checkout", "-q", `fleet/cmd/${TASK_ID}`);
    writeFileSync(joinPath(p, repo, "b.txt"), "fix\n");
    git(repo, "add", "b.txt");
    git(repo, "commit", "-m", "fix");
    git(repo, "checkout", "-q", "main");
    const execPass: Exec = async (cmd, args, opts) => {
      if (cmd === "git") {
        const r = spawnSync("git", args, { cwd: opts?.cwd, encoding: "utf8" });
        return { code: r.status ?? 1, output: `${r.stdout}${r.stderr}` };
      }
      return { code: 0, output: "ok\n" };
    };
    await verifyItem(repo, findItem(readPlan(repo) as Plan, TASK_ID), {
      exec: execPass,
      config: cfg,
      fleetHome: fh,
    });
    const passFleet = await gatherLocalFleet(null, { fleetHome: fh });
    const passRow = topoMod
      .topologyRows([passFleet])
      .find((r: { kind: string }) => r.kind === "ship");
    expect(passRow?.verify).toMatchObject({
      mark: "pass",
      label: "pass",
      color: libMod.OK,
      ...Object.fromEntries(pair.sectors.map((s) => [s, "pass"])),
    });
    const labels = [
      ...(pair.sectors.includes("windows") ? ["Windows"] : []),
      ...(pair.sectors.includes("macos") ? ["macOS"] : []),
      ...pair.sectors.filter((s) => s !== "windows" && s !== "macos"),
    ];
    expect(passRow?.note).toContain(labels.map((l) => `${l} pass`).join(" · "));
  });

  test("the watcher stores pr.verify ledger records onto tasks and nothing is read from GitHub", async () => {
    const fh = joinPath(p, base, `fh-${++seq}`);
    mkdirSync(fh, { recursive: true });
    pairThisMachine(fh);
    const repo = await scratchSpacedock(fh);
    const head = git(repo, "rev-parse", `refs/heads/fleet/cmd/${TASK_ID}`);

    const stop = new AbortController();
    const watcher = runWatcher({
      fleetHome: fh,
      pollMs: 40,
      connect: null,
      verifyMs: null,
      monitorMs: null,
      providerMs: null,
      routeMs: null,
      memoryMs: null,
      budgetCheckMs: null,
      signal: stop.signal,
    });

    try {
      await appendEvent(repo, {
        kind: VERIFY_KIND,
        actor: "watcher",
        data: {
          pr: PR,
          item: TASK_ID,
          head,
          sector: "windows",
          result: "pass",
          detail: "",
        },
      });
      await appendEvent(repo, {
        kind: VERIFY_KIND,
        actor: "watcher",
        data: {
          pr: PR,
          item: TASK_ID,
          head,
          sector: "macos",
          result: "fail",
          detail: "test failed",
        },
      });

      const deadline = Date.now() + 60_000;
      let v = findItem(readPlan(repo) as Plan, TASK_ID).verification;
      while (
        (v?.windows !== "pass" || v?.macos !== "fail") &&
        Date.now() < deadline
      ) {
        await sleep(50);
        v = findItem(readPlan(repo) as Plan, TASK_ID).verification;
      }
      expect(v).toMatchObject({ head, windows: "pass", macos: "fail" });
    } finally {
      stop.abort();
      await watcher;
    }

    const fleet = await gatherLocalFleet(null, { fleetHome: fh });
    const shipRow = topoMod
      .topologyRows([fleet])
      .find((r: { kind: string }) => r.kind === "ship");
    expect(shipRow?.verify).toMatchObject({
      mark: "failed",
      label: "failed",
      windows: "pass",
      macos: "fail",
    });

    // Neither topology module reads check state from GitHub.
    for (const file of [
      joinPath(p, import.meta.dir, "..", "src", "topology.ts"),
      joinPath(p, modDir, "topologyview.js"),
    ]) {
      const src = readFileSync(file, "utf8");
      expect(src).not.toMatch(/gh pr|check_runs|checkRuns|api\.github\.com/i);
    }
  });
});

describe("a Linux Sector on the Ship row (ADR 0003)", () => {
  test("rollup and row text carry the paired Sectors past windows and macos", () => {
    const rolled = rollupShipVerification([
      {
        task: "T1",
        windows: "none",
        macos: "pass",
        others: { "fc-ubuntu": "fail" },
        mark: "failed",
      },
    ]);
    expect(rolled?.others).toEqual({ "fc-ubuntu": "fail" });
    const row = topoMod.shipVerification({ verification: rolled });
    expect(row["fc-ubuntu"]).toBe("fail");
    expect(row.machines).toBe("macOS pass · fc-ubuntu failed");
    // Without other Sectors the row reads as before.
    expect(
      topoMod.shipVerification({
        verification: { mark: "running", windows: "none", macos: "pass" },
      }).machines,
    ).toBe("Windows no result · macOS pass");
  });
});
