// Plan task P9.SS1.SH2.T7: `fleetctl sector rm <machine>` and the screen's Delete machine control.
// The command only forgets the machine in this fleet's list (herdr-core `machine.rm`): it never
// runs anything on the other machine, never touches its files, a fleet home or a secret, and
// refuses this machine. It asks first (--yes skips, a command that is not interactive refuses).
// Every test uses a fake core; none starts or reaches a real one.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { HcRpcError, type HcTransport } from "../src/herdr/client.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import { writeFleetSettings } from "../src/fleet-home.ts";
import { runSectorCommand } from "../src/sector.ts";
import "./herdr-mod-mock.ts";

interface Call {
  method: string;
  params: Record<string, unknown>;
}

const machines = {
  machines: [
    {
      host: "mac",
      id: "abc",
      name: "mac-studio",
      state: "connected",
      target: "me@mac.local",
      version: "0.1.21",
    },
  ],
};

function fake(fail?: { kind: string }) {
  const calls: Call[] = [];
  const transport: HcTransport = {
    request: async (method, params) => {
      calls.push({ method, params: params as Record<string, unknown> });
      if (method === "hello") return { generation: 1 };
      if (method === "machine.list") return machines;
      if (method === "machine.rm") {
        if (fail) {
          throw new HcRpcError({
            code: -32000,
            message: fail.kind,
            data: { kind: fail.kind },
          });
        }
        return { removed: true };
      }
      throw new Error(`unexpected ${method}`);
    },
  };
  const session: HcSession = {
    request: (m, p) => transport.request(m, p ?? {}),
    close: () => {},
  };
  return { calls, connect: async () => session };
}

describe("fleetctl sector rm", () => {
  let home: string;
  beforeAll(() => {
    home = mkdtempSync(join(tmpdir(), "fc-sector-rm-"));
    writeFleetSettings(home, { name: "pc-main" } as never);
  });
  afterAll(() => rmSync(home, { recursive: true, force: true }));

  const run = async (
    args: string[],
    extra: Record<string, unknown> = {},
    f = fake(),
  ) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runSectorCommand(["rm", ...args], {
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      fleetHome: home,
      connect: f.connect,
      ...extra,
    });
    return { code, out, err, calls: f.calls.map((c) => c.method) };
  };

  test("--yes forgets the machine and says what it did", async () => {
    const f = fake();
    const r = await run(["mac-studio", "--yes"], {}, f);
    expect(r.code).toBe(0);
    expect(r.out).toEqual(["removed mac-studio"]);
    expect(f.calls.find((c) => c.method === "machine.rm")?.params).toEqual({
      machine: "mac-studio",
    });
    // Only the machine list is touched: nothing runs, reads or writes on the other machine.
    // (server.status asks this core for its id, for the shared member list; this fake gives none.)
    expect(
      r.calls.filter((m) => m !== "hello" && m !== "server.status"),
    ).toEqual(["machine.rm"]);
  });

  test("not interactive and no --yes: refuses and removes nothing", async () => {
    const r = await run(["mac-studio"], { interactive: false });
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain("--yes");
    expect(r.calls).toEqual([]);
  });

  test("interactive: removes only when the answer is yes", async () => {
    const no = await run(["mac-studio"], {
      interactive: true,
      confirm: async () => false,
    });
    expect(no.code).toBe(1);
    expect(no.calls).toEqual([]);
    const yes = await run(["mac-studio"], {
      interactive: true,
      confirm: async () => true,
    });
    expect(yes.code).toBe(0);
    expect(yes.calls).toContain("machine.rm");
  });

  test("refuses this machine, by its fleet name, its host name or `local`, before reaching the core", async () => {
    for (const name of ["pc-main", "PC-MAIN", "local"]) {
      const r = await run([name, "--yes"]);
      expect(r.code).toBe(1);
      expect(r.err.join("\n")).toContain("this machine");
      expect(r.calls).toEqual([]);
    }
    const byHost = await run(["box-7", "--yes"], {
      hereHost: "box-7",
    } as never);
    expect(byHost.code).toBe(1);
    expect(byHost.calls).toEqual([]);
  });

  test("a machine the core does not know is a clear failure; --json prints the error", async () => {
    const r = await run(
      ["ghost", "--yes"],
      {},
      fake({ kind: "machine_unknown" }),
    );
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain("machine_unknown");
    const j = await run(
      ["ghost", "--yes", "--json"],
      {},
      fake({ kind: "machine_unknown" }),
    );
    expect(j.code).toBe(1);
    expect(JSON.parse(j.err[0] as string).error.kind).toBe("machine_unknown");
  });

  test("a missing name or an unknown option prints the usage", async () => {
    expect((await run(["--yes"])).code).toBe(1);
    const bad = await run(["mac-studio", "--force"]);
    expect(bad.code).toBe(1);
    expect(bad.err.join("\n")).toContain("unknown option --force");
    expect(bad.calls).toEqual([]);
  });

  test("--json prints one JSON line", async () => {
    const r = await run(["mac-studio", "--yes", "--json"]);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out[0] as string)).toEqual({
      removed: "mac-studio",
    });
  });
});

describe("the screen's Delete machine control", () => {
  const modDir = join(import.meta.dir, "..", "mods", "fleet-view");
  const verbs = (
    JSON.parse(
      readFileSync(
        join(import.meta.dir, "..", "docs", "verb-map.json"),
        "utf8",
      ),
    ) as { commands: { hp: string; status: string }[] }
  ).commands;
  let lib: {
    engineHas: (...p: string[]) => boolean;
    toFleetctlCalls: (
      p: unknown[],
      o: Record<string, unknown>,
    ) => { positional: string[]; options: Record<string, unknown> }[];
  };
  beforeAll(async () => {
    lib = (await import(pathToFileURL(join(modDir, "lib.js")).href)) as never;
  });

  test("the verb map marks `vm rm` implemented and the control is shown", () => {
    expect(verbs.find((r) => r.hp === "vm rm")?.status).toBe("implemented");
    expect(lib.engineHas("vm", "rm")).toBe(true);
  });

  test("the password commands stay hidden", () => {
    for (const b of ["add", "set", "sudo", "password", "trust"])
      expect(lib.engineHas("vm", b)).toBe(false);
  });

  test("the screen's call is `sector rm <name> --yes`: the confirm step is on the screen", () => {
    expect(lib.toFleetctlCalls(["vm", "rm", "mac-studio"], {})).toEqual([
      { positional: ["sector", "rm", "mac-studio"], options: { yes: true } },
    ]);
  });

  test("the machine screen confirms in its own control, not in a browser alert", () => {
    const src = readFileSync(join(modDir, "toolbar.js"), "utf8");
    expect(src).toContain("mp-h-vrm-sure");
    expect(src).not.toMatch(/\balert\(|\bconfirm\(/);
  });
});
