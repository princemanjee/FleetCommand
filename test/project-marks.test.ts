// Task P34.SS4.SH1.T1: a project's entry says what is happening to it, and a removal reaches every
// machine. Throwaway fleet homes stand for machines, each with its own projects folder and git
// repository; fake cores carry `fleetctl sector sync` from one to another in this process. No real
// machine, core, fleet home or project is touched.
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commission } from "../src/commission.ts";
import { decommission, removeMissingSpacedock } from "../src/decommission.ts";
import {
  defaultFleetSettings,
  FLEET_HOME_ENV,
  readSpacedockRegistry,
  writeFleetSettings,
  writeSpacedockRegistry,
} from "../src/fleet-home.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import type { MachineView } from "../src/herdr/types.ts";
import { runProjectCommand } from "../src/project-cli.ts";
import { runSectorCommand } from "../src/sector.ts";

const tmp = mkdtempSync(join(tmpdir(), "fc-marks-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

interface Machine {
  id: string;
  home: string;
  projects: string;
  online: boolean;
}

function fleet(tag: string): Record<"a" | "b", Machine> {
  const mk = (id: string): Machine => {
    const home = join(tmp, tag, id, "home");
    const projects = join(tmp, tag, id, "projects");
    mkdirSync(projects, { recursive: true });
    writeFleetSettings(home, {
      ...defaultFleetSettings(),
      fleet_name: id,
      projects_root: projects,
    });
    return { id, home, projects, online: true };
  };
  return { a: mk("one"), b: mk("two") };
}

/** This machine's own repository for the project, commissioned. Returns its folder. */
function register(m: Machine, name: string): string {
  const repo = join(m.projects, name);
  if (!existsSync(repo)) {
    const r = spawnSync("git", ["init", "-q", repo]);
    expect(r.status).toBe(0);
  }
  commission(repo, { fleetHome: m.home });
  return repo;
}

/** What `fleetctl spacedock ls` prints on a machine. */
async function ls(m: Machine): Promise<string> {
  const before = process.env[FLEET_HOME_ENV];
  process.env[FLEET_HOME_ENV] = m.home;
  const out: string[] = [];
  try {
    expect(
      await runProjectCommand(["ls"], {
        out: (l) => out.push(l),
        err: (l) => out.push(l),
      }),
    ).toBe(0);
  } finally {
    if (before === undefined) delete process.env[FLEET_HOME_ENV];
    else process.env[FLEET_HOME_ENV] = before;
  }
  return out.join("\n");
}

function view(m: Machine): MachineView {
  return {
    id: m.id,
    name: m.id,
    host: m.id,
    target: `me@${m.id}`,
    state: m.online ? "connected" : "unreachable",
    version: "0.1.23",
  };
}

async function sector(
  all: Machine[],
  here: Machine,
  args: string[],
  input = "",
): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const request = async (method: string, raw?: unknown): Promise<unknown> => {
    const p = (raw ?? {}) as Record<string, unknown>;
    if (method === "hello")
      return { generation: 1, core: { id: here.id, name: here.id } };
    if (method === "server.status")
      return { core: { id: here.id, name: here.id } };
    if (method === "machine.list")
      return { machines: all.filter((m) => m !== here).map(view) };
    if (method === "machine.exec") {
      const there = all.find((m) => m.id === p.on) as Machine;
      const argv = p.argv as string[];
      const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");
      const answer = (code: number, stdout: string, stderr = "") => ({
        code,
        stdout: b64(stdout),
        stderr: b64(stderr),
        ms: 1,
        timed_out: false,
        truncated: false,
      });
      if (argv[1] === "--version") return answer(0, "0.1.0 (test)\n");
      const r = await sector(
        all,
        there,
        argv.slice(2),
        Buffer.from(String(p.input ?? ""), "base64").toString("utf8"),
      );
      return answer(r.code, `${r.out.join("\n")}\n`, r.err.join("\n"));
    }
    throw new Error(`fake core: unexpected ${method}`);
  };
  const code = await runSectorCommand(args, {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    writeOut: (b) => out.push(Buffer.from(b).toString("utf8")),
    writeErr: (b) => err.push(Buffer.from(b).toString("utf8")),
    fleetHome: here.home,
    connect: async () => ({ request, close: () => {} }) as unknown as HcSession,
    env: {},
    interactive: false,
    hereHost: `${here.id}-host`,
    readInput: async () => input,
    addresses: () => [],
    tailscale: () => undefined,
  });
  return { code, out, err };
}

/** `fleetctl sector sync` on a machine. */
async function sync(all: Machine[], here: Machine): Promise<string[]> {
  const r = await sector(all, here, ["sync"]);
  expect(r.err).toEqual([]);
  expect(r.code).toBe(0);
  return r.out;
}

describe("a removal reaches every machine", () => {
  test("removed on the first, it leaves the second's list and its folder there stays", async () => {
    const { a, b } = fleet("remove");
    const repoA = register(a, "alpha");
    const repoB = register(b, "alpha");
    register(b, "beta");
    await sync([a, b], a);

    decommission(repoA, { fleetHome: a.home });
    await sync([a, b], a);

    expect(await ls(b)).not.toContain("alpha");
    expect(await ls(b)).toContain("beta");
    expect(await ls(a)).not.toContain("alpha");
    expect(existsSync(join(repoB, ".git"))).toBe(true);
    expect(existsSync(join(repoB, ".fleet", "ops.toml"))).toBe(true);
  });

  test("registered again on the first, later, both list it", async () => {
    const { a, b } = fleet("again");
    const repoA = register(a, "alpha");
    register(b, "alpha");
    await sync([a, b], a);
    decommission(repoA, { fleetHome: a.home });
    await sync([a, b], a);
    expect(await ls(b)).not.toContain("alpha");

    register(a, "alpha");
    await sync([a, b], a);

    expect(await ls(a)).toContain("alpha");
    expect(await ls(b)).toContain("alpha");
  });

  test("a machine that was off and still holds the old entry does not bring it back", async () => {
    const { a, b } = fleet("off");
    const repoA = register(a, "alpha");
    // The second machine's entry is from before there were marks.
    const repoB = join(b.projects, "alpha");
    mkdirSync(repoB);
    writeFileSync(
      join(b.home, "spacedocks.json"),
      JSON.stringify([
        {
          name: "alpha",
          path: repoB,
          registered_at: "2026-01-01T00:00:00.000Z",
        },
      ]),
    );
    b.online = false;
    decommission(repoA, { fleetHome: a.home });
    await sync([a, b], a);

    b.online = true;
    const said = await sync([a, b], b);
    expect(said).toContain(
      "took alpha off the list of projects (its folder stays)",
    );
    await sync([a, b], a);

    expect(await ls(a)).not.toContain("alpha");
    expect(await ls(b)).not.toContain("alpha");
    expect(existsSync(repoB)).toBe(true);
  });

  test("a stale entry removed by `rm` does not take the same-named project elsewhere", async () => {
    const { a, b } = fleet("stale");
    register(a, "alpha");
    register(b, "alpha");
    const old = join(a.home, "..", "old", "alpha");
    writeSpacedockRegistry(a.home, [
      ...readSpacedockRegistry(a.home),
      { name: "alpha", path: old },
    ]);
    removeMissingSpacedock(old, { fleetHome: a.home });
    await sync([a, b], a);

    expect(await ls(a)).toContain("alpha");
    expect(await ls(b)).toContain("alpha");
  });
});

describe("a project's entry says what is happening to it", () => {
  test("ls names new, registering and de-registering beside paused", async () => {
    const { a } = fleet("states");
    const states = [
      "new",
      "registering",
      "de-registering",
      "paused",
      "active",
    ] as const;
    for (const s of states) register(a, `p-${s}`);
    writeSpacedockRegistry(
      a.home,
      readSpacedockRegistry(a.home).map((e) => ({
        ...e,
        status: e.name.slice(2) as (typeof states)[number],
      })),
    );

    const lines = (await ls(a)).split("\n");

    for (const s of states.slice(0, 4))
      expect(lines.find((l) => l.startsWith(`p-${s} `))).toEndWith(`(${s})`);
    expect(lines.find((l) => l.startsWith("p-active "))).not.toContain("(");
  });
});
