// Plan task 115: StarFleet Command unreachable. A fake service on a local port stands in for
// StarFleet Command, a scripted core stands in for herdr-core (machine state, the First Mate's
// terminal and what is sent to it); nothing real is touched. The same command on macOS and
// Windows: bun test test/route-watch.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getBerth } from "../src/berth.ts";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { listInbox } from "../src/inbox.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import { addItem } from "../src/plan-store.ts";
import { runRouteCommand } from "../src/route.ts";
import { routeCheckPass } from "../src/route-watch.ts";
import { launchShip } from "../src/ship.ts";
import { FIRST_MATE_ROLE, ROLE_LABEL } from "../src/wake-queue.ts";

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-rw-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

/** A commissioned repository with a launched Ship `s1` whose Task `t1` has a berth. */
async function sampleRepo(home: string, name: string): Promise<string> {
  const dir = join(base, name);
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.invalid");
  git(dir, "config", "user.name", "t");
  writeFileSync(join(dir, "a.txt"), "a\n");
  git(dir, "add", "a.txt");
  git(dir, "commit", "-q", "-m", "init");
  commission(dir, { fleetHome: home } as never);
  writeFileSync(
    join(dir, ".fleet", "ledger", "plan.json"),
    `${JSON.stringify({
      title: "t",
      project: "p",
      labels: {
        epic: "Planet",
        feature: "Space Station",
        sprint: "Ship",
        task: "Task",
        item: "Target",
      },
      items: [],
    })}\n`,
  );
  await addItem(dir, { level: "epic", id: "P1", title: "Planet" });
  await addItem(dir, { level: "feature", id: "SS1", parent: "P1", title: "S" });
  await addItem(dir, {
    level: "sprint",
    id: "s1",
    parent: "SS1",
    title: "Ship",
  });
  await addItem(dir, { level: "task", id: "t1", parent: "s1", title: "T1" });
  await launchShip(dir, "s1", { shipClass: "codex" });
  getBerth(dir, "t1", { ship: "s1" });
  return dir;
}

interface Fake {
  server: Server;
  port: number;
  stop: () => Promise<void>;
}
function startFake(port = 0): Promise<Fake> {
  return new Promise((resolve) => {
    const server = createServer((_req, res) => {
      res.statusCode = 200;
      res.end('{"status":"ok"}');
    });
    server.listen(port, "127.0.0.1", () =>
      resolve({
        server,
        port: (server.address() as { port: number }).port,
        stop: () =>
          new Promise<void>((r) => {
            server.closeAllConnections?.();
            server.close(() => r());
          }),
      }),
    );
  });
}

/** A scripted core: one machine in a given state and an idle First Mate terminal. */
function scriptedCore(
  machineState: string,
  mate = true,
  more: Record<string, unknown>[] = [],
) {
  const sent: string[] = [];
  const sentTo: string[] = [];
  const connect = async () =>
    ({
      request: async (method: string, params: Record<string, unknown>) => {
        if (method === "hello") return { generation: 1 };
        if (method === "machine.list")
          return {
            machines: [
              { name: "other", target: "x@other.invalid", state: machineState },
            ],
          };
        if (method === "terminal.list")
          return {
            terminals: [
              ...(mate
                ? [
                    {
                      address: "fm1",
                      labels: { [ROLE_LABEL]: FIRST_MATE_ROLE },
                      state: "live",
                      status: { state: "idle" },
                    },
                  ]
                : []),
              ...more,
            ],
          };
        // What a real idle agent shows: its empty prompt.
        if (method === "terminal.read")
          return { text: "──────────────────────\n❯ \n──────────────────────" };
        if (method === "terminal.send") {
          sent.push(params.text as string);
          sentTo.push(params.terminal as string);
          return { turn: 1 };
        }
        throw new Error(`unexpected ${method}`);
      },
      close() {},
    }) as never;
  return { connect, sent, sentTo };
}

function settings(home: string, s: Record<string, unknown>): void {
  mkdirSync(home, { recursive: true });
  writeFileSync(
    join(home, "settings.json"),
    JSON.stringify({
      schema_version: 1,
      fleet_name: "test",
      memory_alpha_sector: "windows",
      ...s,
    }),
  );
}

async function route(
  args: string[],
  home: string,
  core: ReturnType<typeof scriptedCore>,
) {
  const out: string[] = [];
  const code = await runRouteCommand(args, {
    out: (l) => out.push(l),
    err: () => {},
    home,
    env: { FLEET_HOME: home, PATH: "", FLEET_ROUTE_GRACE_MS: "0" },
    connect: core.connect,
  });
  return { code, body: JSON.parse(out[0] as string) };
}

/** One `route check` pass with the real 2-minute grace and a fake clock. */
function graceCheck(
  home: string,
  core: ReturnType<typeof scriptedCore>,
  at: number,
) {
  return routeCheckPass({
    out: () => {},
    err: () => {},
    home,
    env: { FLEET_HOME: home, PATH: "" },
    connect: core.connect,
    clock: () => new Date(at),
  });
}

function kinds(repo: string): string[] {
  return readLedger(ledgerPath(repo)).records.map((r) => r.kind);
}

describe("StarFleet Command goes down and comes back", () => {
  test("holds the Ship, wakes the First Mate once and resumes", async () => {
    const home = join(base, "home1");
    const fake = await startFake();
    settings(home, { starfleet_command: `http://127.0.0.1:${fake.port}` });
    const repo = await sampleRepo(home, "repo1");
    const core = scriptedCore("connected");

    const up = await route(["check", "--json"], home, core);
    expect(up.body.reachable).toBe(true);
    expect(up.body.held).toEqual([]);

    await fake.stop();
    const started = Date.now();
    const down = await route(["status", "--json"], home, core);
    expect(Date.now() - started).toBeLessThan(30_000);
    expect(down.body.reachable).toBe(false);
    expect(down.body.cause).toBe("service-down");
    expect(down.body.first_mate.through_starfleet_command).toBe(false);

    const held = await route(["check", "--json"], home, core);
    expect(held.code).toBe(1);
    expect(held.body.changed).toBe("held");
    expect(held.body.wake).toBe("delivered");
    expect(core.sent).toHaveLength(1);
    expect(core.sent[0]).toContain("StarFleet Command is unreachable");
    expect(kinds(repo)).toContain("ship.held");
    expect(listInbox(repo, "t1", { home: undefined }).length).toBe(1);

    // The status and the Ship list show it as held.
    const status = await route(["status", "--json"], home, core);
    expect(status.body.held_ships.map((h: { ship: string }) => h.ship)).toEqual(
      ["s1"],
    );
    const out: string[] = [];
    process.env.FLEET_HOME = home;
    await main(
      ["ship", "ls", "--json", "--repo", repo],
      (l) => out.push(l),
      () => {},
    );
    expect(JSON.parse(out[0] as string)[0].held.cause).toBe("service-down");

    // Still down: nothing more happens, no second message.
    const again = await route(["check", "--json"], home, core);
    expect(again.body.changed).toBeUndefined();
    expect(core.sent).toHaveLength(1);

    // It starts again on the same port: the Ship resumes.
    const back = await startFake(
      Number(new URL(`http://127.0.0.1:${fake.port}`).port),
    );
    try {
      const resumed = await route(["check", "--json"], home, core);
      expect(resumed.code).toBe(0);
      expect(resumed.body.changed).toBe("resumed");
      expect(kinds(repo)).toContain("ship.resumed");
      expect(listInbox(repo, "t1", {}).length).toBe(2);
      const after = await route(["status", "--json"], home, core);
      expect(after.body.held_ships).toEqual([]);
    } finally {
      await back.stop();
    }
  });

  test("the recovery line is not typed into a terminal left with only a shell (P30.SS1.SH1.T30)", async () => {
    const home = join(base, "home-shell");
    const fake = await startFake();
    settings(home, { starfleet_command: `http://127.0.0.1:${fake.port}` });
    await sampleRepo(home, "repo-shell");
    const labels = {
      "fleet.role": "commander",
      "fleet.class": "claude-code",
      "fleet.spacedock": "repo-shell",
      "fleet.task": "t1",
    };
    const zsh = ["/bin/zsh", "-l"];
    const core = scriptedCore("connected", true, [
      {
        address: "shell1",
        argv: zsh,
        foreground: { argv: zsh, cwd: "/", name: "zsh", pid: 7 },
        labels,
        state: "live",
        status: null,
      },
      {
        address: "agent1",
        argv: ["claude"],
        labels,
        state: "live",
        status: { state: "idle" },
      },
    ]);
    await route(["check", "--json"], home, core);
    await fake.stop();
    await route(["check", "--json"], home, core);
    const back = await startFake(fake.port);
    try {
      const resumed = await route(["check", "--json"], home, core);
      expect(resumed.body.changed).toBe("resumed");
      expect(core.sentTo).toContain("agent1");
      expect(core.sentTo).not.toContain("shell1");
    } finally {
      await back.stop();
    }
  });

  test("tells the Sector being offline from the service being down", async () => {
    const home = join(base, "home2");
    settings(home, {
      starfleet_command: "http://127.0.0.1:9",
      starfleet_command_sector: "other",
      starfleet_command_transport: "ssh",
    });
    const offline = await route(
      ["status", "--json"],
      home,
      scriptedCore("unreachable"),
    );
    expect(offline.body.reachable).toBe(false);
    expect(offline.body.cause).toBe("sector-offline");
    expect(offline.body.sector_state).toBe("unreachable");
    const closed = await route(
      ["status", "--json"],
      home,
      scriptedCore("connected"),
    );
    expect(closed.body.cause).toBe("tunnel-closed");
  });

  test("one missed probe is not an outage; sustained failure holds and wakes once", async () => {
    const home = join(base, "home4");
    const fake = await startFake();
    settings(home, { starfleet_command: `http://127.0.0.1:${fake.port}` });
    const repo = await sampleRepo(home, "repo4");
    const core = scriptedCore("connected");
    const t0 = Date.now();
    const port = fake.port;

    // One failed probe, then success: no hold, no wake.
    await fake.stop();
    const miss = await graceCheck(home, core, t0);
    expect(miss.reachable).toBe(true);
    expect(miss.changed).toBeUndefined();
    const back = await startFake(port);
    const ok = await graceCheck(home, core, t0 + 5_000);
    expect(ok.reachable).toBe(true);
    expect(ok.changed).toBeUndefined();
    expect(core.sent).toHaveLength(0);
    expect(kinds(repo)).not.toContain("ship.held");
    await back.stop();

    // Failure that lasts: nothing before 2 minutes, then one hold and one wake.
    const first = await graceCheck(home, core, t0 + 10_000);
    expect(first.changed).toBeUndefined();
    const within = await graceCheck(home, core, t0 + 10_000 + 119_000);
    expect(within.changed).toBeUndefined();
    expect(core.sent).toHaveLength(0);
    const down = await graceCheck(home, core, t0 + 10_000 + 120_000);
    expect(down.reachable).toBe(false);
    expect(down.changed).toBe("held");
    expect(core.sent).toHaveLength(1);
    expect(kinds(repo)).toContain("ship.held");
    await graceCheck(home, core, t0 + 10_000 + 130_000);
    expect(core.sent).toHaveLength(1);
  });

  test("a fleet that names no StarFleet Command is not watched", async () => {
    const home = join(base, "home3");
    settings(home, { starfleet_command: null });
    const r = await route(["check", "--json"], home, scriptedCore("connected"));
    expect(r.body.active).toBe(false);
  });
});
