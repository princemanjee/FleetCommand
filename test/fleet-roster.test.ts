// Task P2.SS1.SH1.T65 (mirror of P10.SS1.SH1.T52): a machine added, renamed or removed on one fleet
// machine reaches every other. The owner's case: the PC listed only the Mac, while the Mac listed the
// PC, its Linux containers (reached at 127.0.0.1 from the Mac alone) and the ROG laptop.
//
// The first part checks the member list's merge rules on their own. The second builds a fake fleet
// of fake cores (PC, Mac, two containers, ROG) that dial each other by address, and drives the real
// `fleetctl sector` and `fleet` commands on each; another machine's fleetctl runs in this process
// against that machine's fake core and fleet home. No real machine, core, ssh or network is touched.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  applyRoster,
  emptyRoster,
  memberRows,
  mergeRosters,
  observeCore,
  onlyFromReporter,
  planActions,
  type Roster,
  readAddFailures,
  readRoster,
  recordChange,
  targetHost,
} from "../src/fleet-roster.ts";
import { runFleetCommand, runInFleet } from "../src/fleets.ts";
import { HcRpcError } from "../src/herdr/client.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import type { MachineView } from "../src/herdr/types.ts";
import { runSectorCommand } from "../src/sector.ts";

const tmp = mkdtempSync(join(tmpdir(), "fc-roster-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function view(id: string, name: string, target: string): MachineView {
  return {
    id,
    name,
    host: name,
    target,
    state: "connected",
    version: "0.1.23",
  };
}

describe("the member list's rules", () => {
  const mac = { id: "MAC", name: "macstudio" };
  const pc = { id: "PC", name: "prince-desktop" };

  test("loopback and via targets are only for the machine that recorded them", () => {
    expect(targetHost("ssh://fleet@127.0.0.1:2221")).toBe("127.0.0.1");
    expect(targetHost("prince@10.0.0.177")).toBe("10.0.0.177");
    expect(targetHost("me@[::1]:22")).toBe("::1");
    expect(onlyFromReporter({ target: "ssh://fleet@127.0.0.1:2221" })).toBe(
      true,
    );
    expect(onlyFromReporter({ target: "fleet@localhost" })).toBe(true);
    expect(onlyFromReporter({ target: "wsl.exe -d Ubuntu", via: true })).toBe(
      true,
    );
    expect(onlyFromReporter({ target: "prince@10.0.0.177" })).toBe(false);
  });

  test("the merge is the same in any order and twice is once", () => {
    const a = observeCore(
      emptyRoster(),
      mac,
      [view("ROG", "10.0.0.177", "prince@10.0.0.177")],
      5,
    );
    const b = observeCore(
      emptyRoster(),
      pc,
      [view("ROG", "rog", "me@rog.local")],
      7,
    );
    expect(mergeRosters(a, b)).toEqual(mergeRosters(b, a));
    expect(mergeRosters(a, mergeRosters(a, b))).toEqual(mergeRosters(a, b));
    // One machine under two names is one member, with both machines' way of reaching it.
    const rog = mergeRosters(a, b).members.filter((m) => m.id === "ROG");
    expect(rog).toHaveLength(1);
    expect(Object.keys(rog[0]?.reach ?? {}).sort()).toEqual(["MAC", "PC"]);
  });

  test("a command's rename and removal win over what a core only saw", () => {
    let r = observeCore(
      emptyRoster(),
      mac,
      [view("ROG", "10.0.0.177", "prince@10.0.0.177")],
      5,
    );
    r = recordChange(
      r,
      { id: "ROG", name: "rog", removed: false },
      "prince-desktop",
      100,
    );
    r = observeCore(
      r,
      mac,
      [view("ROG", "10.0.0.177", "prince@10.0.0.177")],
      200,
    );
    expect(r.members.find((m) => m.id === "ROG")?.name).toBe("rog");
    r = recordChange(
      r,
      { id: "ROG", name: "rog", removed: true },
      "macstudio",
      300,
    );
    r = mergeRosters(
      r,
      observeCore(emptyRoster(), pc, [view("ROG", "rog", "me@rog")], 400),
    );
    expect(r.members.find((m) => m.id === "ROG")?.removed).toBe(true);
  });

  test("the plan adds by another machine's address, never by its loopback one, and keeps its own", () => {
    const fromMac = observeCore(
      emptyRoster(),
      mac,
      [
        view("ROG", "10.0.0.177", "prince@10.0.0.177"),
        view("UBU", "fc-ubuntu", "ssh://fleet@127.0.0.1:2221"),
        view("PC", "prince-desktop", "princ@PRINCE-Desktop.local"),
      ],
      5,
    );
    const pcCore = [view("MAC", "macstudio", "macstudio@10.0.0.214")];
    const r = observeCore(fromMac, pc, pcCore, 6);
    expect(planActions(r, pc, pcCore)).toEqual([
      {
        kind: "add",
        id: "ROG",
        name: "10.0.0.177",
        targets: ["prince@10.0.0.177"],
      },
    ]);
    const rows = memberRows(r, pc, pcCore);
    expect(rows.map((x) => [x.name, x.how, x.through ?? ""])).toEqual([
      ["10.0.0.177", "waiting", ""],
      ["fc-ubuntu", "through", "macstudio"],
      ["macstudio", "direct", ""],
      ["prince-desktop", "this_machine", ""],
    ]);
    // A machine with the same name under another id still shows once (B43: doubled container rows).
    const sameName = memberRows(
      observeCore(
        emptyRoster(),
        mac,
        [view("UBU-OLD", "fc-ubuntu", "ssh://old")],
        8,
      ),
      pc,
      [view("UBU", "fc-ubuntu", "ssh://fleet@127.0.0.1:2221")],
    );
    expect(sameName.filter((x) => x.name === "fc-ubuntu")).toHaveLength(1);
    expect(sameName.find((x) => x.name === "fc-ubuntu")?.how).toBe("direct");
    // The Mac reaches the PC its own way; it is never re-added or changed there.
    const macCore = [
      view("ROG", "10.0.0.177", "prince@10.0.0.177"),
      view("UBU", "fc-ubuntu", "ssh://fleet@127.0.0.1:2221"),
      view("PC", "prince-desktop", "princ@PRINCE-Desktop.local"),
    ];
    expect(planActions(observeCore(r, mac, macCore, 7), mac, macCore)).toEqual(
      [],
    );
  });
});

// ---- A fake fleet --------------------------------------------------------------------------

interface FakeMachine {
  id: string;
  name: string;
  home: string;
  online: boolean;
  machines: MachineView[];
  /** Its own network addresses, as its fleetctl reads them (B42). */
  addresses?: string[];
}

/** Every machine by id, and what each address dials (`only`: dialled from that machine alone). */
interface Net {
  all: Map<string, FakeMachine>;
  addresses: Record<string, { id: string; only?: string }>;
}

function rpcError(kind: string, message = kind): HcRpcError {
  return new HcRpcError({ code: -32000, message, data: { kind } });
}

function b64(s: string): string {
  return Buffer.from(s, "utf8").toString("base64");
}

/** Run a fleetctl command as machine `x` would. */
async function fleetctl(
  net: Net,
  x: FakeMachine,
  args: string[],
  input = "",
): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const base = {
    out: (l: string) => out.push(l),
    err: (l: string) => err.push(l),
    writeOut: (b: Uint8Array) => out.push(Buffer.from(b).toString("utf8")),
    writeErr: (b: Uint8Array) => err.push(Buffer.from(b).toString("utf8")),
    fleetHome: x.home,
    connect: async () => session(net, x),
    env: {},
    version: "0.1.0",
    interactive: false,
    hereHost: `${x.name}-host`,
    readInput: async () => input,
    addresses: () => x.addresses ?? [],
    tailscale: () => undefined,
  };
  let code: number;
  if (args[0] === "sector") code = await runSectorCommand(args.slice(1), base);
  else if (args[0] === "fleet")
    code = await runFleetCommand(args.slice(1), base);
  else if (args[0] === "--fleet") {
    const fleet = args[1] as string;
    code = await runInFleet(fleet, args.slice(2), base);
  } else if (args[0] === "whoami") {
    out.push(x.name);
    code = 0;
  } else throw new Error(`fake fleetctl: ${args.join(" ")}`);
  return { code, out, err };
}

function session(net: Net, x: FakeMachine): HcSession {
  const request = async (method: string, raw?: unknown): Promise<unknown> => {
    const p = (raw ?? {}) as Record<string, unknown>;
    if (method === "hello")
      return { generation: 1, core: { id: x.id, name: x.name } };
    if (method === "server.status") return { core: { id: x.id, name: x.name } };
    if (method === "machine.list")
      return {
        machines: x.machines.map((m) => ({
          ...m,
          state: net.all.get(m.id)?.online ? "connected" : "unreachable",
        })),
      };
    if (method === "machine.add") {
      const target = p.target as string;
      const a = net.addresses[target];
      const there = a === undefined ? undefined : net.all.get(a.id);
      if (
        a === undefined ||
        there === undefined ||
        !there.online ||
        (a.only !== undefined && a.only !== x.id)
      )
        throw rpcError("unreachable", `cannot reach ${target}`);
      if (x.machines.some((m) => m.id === a.id))
        throw rpcError("already_added");
      if (x.machines.some((m) => m.name === p.name))
        throw rpcError("name_taken");
      const m = view(a.id, p.name as string, target);
      x.machines.push(m);
      return m;
    }
    if (method === "machine.rename") {
      const m = x.machines.find((y) => y.name === p.machine);
      if (m === undefined) throw rpcError("not_found");
      m.name = p.new_name as string;
      return m;
    }
    if (method === "machine.rm") {
      const before = x.machines.length;
      x.machines = x.machines.filter((y) => y.name !== p.machine);
      if (x.machines.length === before) throw rpcError("not_found");
      return { removed: true };
    }
    if (method === "machine.exec") {
      const m = x.machines.find((y) => y.name === p.on);
      const there = m === undefined ? undefined : net.all.get(m.id);
      if (there === undefined || !there.online)
        throw rpcError("unreachable", `${String(p.on)} is not connected`);
      const argv = p.argv as string[];
      if (argv[1] === "--version")
        return {
          code: 0,
          stdout: b64("0.1.0 (test)\n"),
          stderr: "",
          ms: 1,
          timed_out: false,
          truncated: false,
        };
      const input =
        typeof p.input === "string"
          ? Buffer.from(p.input, "base64").toString("utf8")
          : "";
      const r = await fleetctl(net, there, argv.slice(1), input);
      return {
        code: r.code,
        stdout: b64(
          r.out.map((l) => (l.endsWith("\n") ? l : `${l}\n`)).join(""),
        ),
        stderr: b64(r.err.join("\n")),
        ms: 1,
        timed_out: false,
        truncated: false,
      };
    }
    throw new Error(`fake core: unexpected ${method}`);
  };
  return { request: (m, p) => request(m, p), close: () => {} } as HcSession;
}

/** The owner's fleet on 3 Dec 2026: the PC knows only the Mac; the Mac knows everyone. */
function ownersFleet(
  tag: string,
): Net & Record<"pc" | "mac" | "ubuntu" | "debian" | "rog", FakeMachine> {
  const mk = (id: string, name: string): FakeMachine => ({
    id,
    name,
    home: join(tmp, tag, name),
    online: true,
    machines: [],
  });
  const pc = mk("PC", "prince-desktop");
  const mac = mk("MAC", "macstudio");
  const ubuntu = mk("UBU", "fc-ubuntu");
  const debian = mk("DEB", "fc-debian");
  const rog = mk("ROG", "laptop-tp0nnl4l");
  const all = new Map([pc, mac, ubuntu, debian, rog].map((m) => [m.id, m]));
  const addresses = {
    "princ@PRINCE-Desktop.local": { id: "PC" },
    "macstudio@10.0.0.214": { id: "MAC" },
    "prince@10.0.0.177": { id: "ROG" },
    "ssh://fleet@127.0.0.1:2221": { id: "UBU", only: "MAC" },
    "ssh://fleet@127.0.0.1:2222": { id: "DEB", only: "MAC" },
    "me@new-box": { id: "NEW" },
  };
  pc.machines = [view("MAC", "macstudio", "macstudio@10.0.0.214")];
  mac.machines = [
    view("PC", "prince-desktop", "princ@PRINCE-Desktop.local"),
    view("UBU", "fc-ubuntu", "ssh://fleet@127.0.0.1:2221"),
    view("DEB", "fc-debian", "ssh://fleet@127.0.0.1:2222"),
    view("ROG", "10.0.0.177", "prince@10.0.0.177"),
  ];
  return { all, addresses, pc, mac, ubuntu, debian, rog };
}

/** The member names `sector ls --json` gives on a machine. */
async function memberNames(net: Net, x: FakeMachine): Promise<string[]> {
  const r = await fleetctl(net, x, ["sector", "ls", "--json"]);
  expect(r.code).toBe(0);
  const j = JSON.parse(r.out[0] as string) as { members: { name: string }[] };
  return j.members.map((m) => m.name);
}

async function rows(net: Net, x: FakeMachine) {
  const r = await fleetctl(net, x, ["sector", "ls", "--json"]);
  return (
    JSON.parse(r.out[0] as string) as {
      members: { name: string; how: string; through?: string }[];
    }
  ).members;
}

describe("shared membership across a fake fleet", () => {
  test("one sync on the PC brings in everything the Mac knows, and every machine lists the same members", async () => {
    const f = ownersFleet("first");
    const before = await memberNames(f, f.pc);
    expect(before).toEqual(["macstudio", "prince-desktop"]);

    const s = await fleetctl(f, f.pc, ["sector", "sync"]);
    expect(s.err).toEqual([]);
    expect(s.code).toBe(0);
    expect(s.out).toContain("added 10.0.0.177 (prince@10.0.0.177)");

    // The PC added the ROG itself (its address works from anywhere), and not the containers.
    expect(f.pc.machines.map((m) => m.name).sort()).toEqual([
      "10.0.0.177",
      "macstudio",
    ]);
    const pcRows = await rows(f, f.pc);
    expect(pcRows.find((r) => r.name === "fc-ubuntu")).toMatchObject({
      how: "through",
      through: "macstudio",
    });
    expect(pcRows.find((r) => r.name === "fc-debian")).toMatchObject({
      how: "through",
      through: "macstudio",
    });

    // The ROG, reached by the PC's second round, added the PC and the Mac by their addresses.
    expect(f.rog.machines.map((m) => m.name).sort()).toEqual([
      "macstudio",
      "prince-desktop",
    ]);

    const everyone = [
      "10.0.0.177",
      "fc-debian",
      "fc-ubuntu",
      "macstudio",
      "prince-desktop",
    ];
    expect(await memberNames(f, f.pc)).toEqual(everyone);
    expect(await memberNames(f, f.mac)).toEqual(everyone);
    expect(await memberNames(f, f.rog)).toEqual(everyone);

    // The Mac's own entries, and its way of reaching each, are unchanged.
    expect(f.mac.machines.map((m) => `${m.name} ${m.target}`)).toEqual([
      "prince-desktop princ@PRINCE-Desktop.local",
      "fc-ubuntu ssh://fleet@127.0.0.1:2221",
      "fc-debian ssh://fleet@127.0.0.1:2222",
      "10.0.0.177 prince@10.0.0.177",
    ]);

    // A second sync changes nothing and duplicates nothing.
    const again = await fleetctl(f, f.pc, ["sector", "sync"]);
    expect(again.out.filter((l) => l.startsWith("added"))).toEqual([]);
    expect(f.pc.machines).toHaveLength(2);
    expect(readRoster(f.pc.home).members).toHaveLength(5);
  });

  test("the text list says how each member is reached", async () => {
    const f = ownersFleet("text");
    await fleetctl(f, f.pc, ["sector", "sync"]);
    const r = await fleetctl(f, f.pc, ["sector", "ls"]);
    expect(r.out.find((l) => l.startsWith("fc-ubuntu"))).toMatch(
      /through\s+macstudio \(ssh:\/\/fleet@127\.0\.0\.1:2221 from there\)/,
    );
    expect(r.out.find((l) => l.startsWith("prince-desktop"))).toMatch(
      /this machine/,
    );
    expect(r.out.find((l) => l.startsWith("10.0.0.177"))).toMatch(
      /connected\s+prince@10\.0\.0\.177/,
    );
  });

  test("fleet ls on the PC lists the containers as reached through the Mac, not as broken", async () => {
    const f = ownersFleet("fleetls");
    await fleetctl(f, f.pc, ["sector", "sync"]);
    const r = await fleetctl(f, f.pc, ["fleet", "ls", "--json"]);
    expect(r.code).toBe(0);
    const j = JSON.parse(r.out[0] as string) as {
      fleets: { name: string; via?: string }[];
      unreachable: { name: string }[];
    };
    expect(j.unreachable).toEqual([]);
    expect(
      j.fleets.map((x) => `${x.name}${x.via ? ` via ${x.via}` : ""}`).sort(),
    ).toEqual([
      "10.0.0.177",
      "fc-debian via macstudio",
      "fc-ubuntu via macstudio",
      "local",
      "macstudio",
    ]);
    // The Mac's own list has the same machines, all direct.
    const m = JSON.parse(
      (await fleetctl(f, f.mac, ["fleet", "ls", "--json"])).out[0] as string,
    ) as {
      fleets: { name: string; via?: string }[];
    };
    expect(m.fleets.map((x) => x.name).sort()).toEqual([
      "10.0.0.177",
      "fc-debian",
      "fc-ubuntu",
      "local",
      "prince-desktop",
    ]);
    expect(m.fleets.some((x) => x.via !== undefined)).toBe(false);
  });

  test("--fleet on the PC commands a container through the Mac", async () => {
    const f = ownersFleet("relay");
    await fleetctl(f, f.pc, ["sector", "sync"]);
    const r = await fleetctl(f, f.pc, ["--fleet", "fc-ubuntu", "whoami"]);
    expect(r.code).toBe(0);
    expect(r.out.join("")).toContain("fc-ubuntu");
  });

  test("a rename on the PC reaches the Mac and the ROG; each keeps its own address", async () => {
    const f = ownersFleet("rename");
    await fleetctl(f, f.pc, ["sector", "sync"]);
    const r = await fleetctl(f, f.pc, [
      "sector",
      "rename",
      "10.0.0.177",
      "rog",
    ]);
    expect(r.err).toEqual([]);
    expect(r.code).toBe(0);
    expect(f.pc.machines.find((m) => m.id === "ROG")?.name).toBe("rog");
    expect(f.mac.machines.find((m) => m.id === "ROG")).toMatchObject({
      name: "rog",
      target: "prince@10.0.0.177",
    });
    expect(await memberNames(f, f.rog)).toContain("rog");
    expect(await memberNames(f, f.rog)).not.toContain("10.0.0.177");
  });

  test("a removal on the ROG reaches every machine and a later sync does not bring it back", async () => {
    const f = ownersFleet("remove");
    await fleetctl(f, f.pc, ["sector", "sync"]);
    const r = await fleetctl(f, f.rog, [
      "sector",
      "rm",
      "prince-desktop",
      "--yes",
    ]);
    expect(r.code).toBe(0);
    expect(f.rog.machines.map((m) => m.name)).toEqual(["macstudio"]);
    expect(f.mac.machines.some((m) => m.id === "PC")).toBe(false);
    await fleetctl(f, f.mac, ["sector", "sync"]);
    expect(f.mac.machines.some((m) => m.id === "PC")).toBe(false);
    expect(await memberNames(f, f.mac)).not.toContain("prince-desktop");
  });

  test("removing a container from the PC, where it is reached through the Mac, removes it on the Mac", async () => {
    const f = ownersFleet("rm-through");
    await fleetctl(f, f.pc, ["sector", "sync"]);
    const r = await fleetctl(f, f.pc, ["sector", "rm", "fc-debian", "--yes"]);
    expect(r.err).toEqual([]);
    expect(r.code).toBe(0);
    expect(f.mac.machines.some((m) => m.id === "DEB")).toBe(false);
    expect(await memberNames(f, f.pc)).not.toContain("fc-debian");
  });

  test("a machine offline during a change catches up when it is next reachable", async () => {
    const f = ownersFleet("offline");
    await fleetctl(f, f.pc, ["sector", "sync"]);
    // A new machine joins on the Mac while the ROG is off.
    const fresh: FakeMachine = {
      id: "NEW",
      name: "new-box",
      home: join(tmp, "offline", "new-box"),
      online: true,
      machines: [],
    };
    f.all.set("NEW", fresh);
    f.rog.online = false;
    f.mac.machines.push(view("NEW", "new-box", "me@new-box"));
    const s = await fleetctl(f, f.mac, ["sector", "sync"]);
    expect(s.out.some((l) => l.startsWith("not reached: 10.0.0.177"))).toBe(
      true,
    );
    expect(f.pc.machines.some((m) => m.id === "NEW")).toBe(true);
    expect(f.rog.machines.some((m) => m.id === "NEW")).toBe(false);
    // The ROG comes back; its own watcher's sync (or anyone's) brings it in line.
    f.rog.online = true;
    await fleetctl(f, f.rog, ["sector", "sync"]);
    expect(f.rog.machines.some((m) => m.id === "NEW")).toBe(true);
    expect(await memberNames(f, f.rog)).toEqual(await memberNames(f, f.pc));
  });

  test("sector merge refuses input that is not a member list", async () => {
    const f = ownersFleet("merge");
    const r = await fleetctl(
      f,
      f.pc,
      ["sector", "merge", "--json"],
      "not json",
    );
    expect(r.code).toBe(1);
    expect(r.err[0]).toContain("bad_input");
  });
});

describe("B42: the ROG adds the PC and the Mac by an address that works from it", () => {
  /** 3 Dec 2026: the PC and the Mac know each other by .local names only they can resolve. */
  function b42Fleet(): Net & Record<"pc" | "mac" | "rog", FakeMachine> {
    const mk = (
      id: string,
      name: string,
      addresses: string[],
    ): FakeMachine => ({
      id,
      name,
      home: join(tmp, "b42", name),
      online: true,
      machines: [],
      addresses,
    });
    const pc = mk("PC", "prince-desktop", ["10.0.0.12", "172.20.16.1"]);
    const mac = mk("MAC", "macstudios-mac-studio", ["10.0.0.214"]);
    const rog = mk("ROG", "rog", ["10.0.0.177"]);
    const all = new Map([pc, mac, rog].map((m) => [m.id, m]));
    const addresses = {
      // A .local name resolves only on the machine that recorded it.
      "princ@PRINCE-Desktop.local": { id: "PC", only: "MAC" },
      "macstudio@MacStudios-Mac-Studio.local": { id: "MAC", only: "PC" },
      "princ@10.0.0.12": { id: "PC" },
      "macstudio@10.0.0.214": { id: "MAC" },
      "prince@10.0.0.177": { id: "ROG" },
    };
    pc.machines = [
      view(
        "MAC",
        "macstudios-mac-studio",
        "macstudio@MacStudios-Mac-Studio.local",
      ),
      view("ROG", "rog", "prince@10.0.0.177"),
    ];
    mac.machines = [view("PC", "prince-desktop", "princ@PRINCE-Desktop.local")];
    return { all, addresses, pc, mac, rog };
  }

  test("after the PC's sync the ROG lists both as connected, by their own addresses", async () => {
    const f = b42Fleet();
    const s = await fleetctl(f, f.pc, ["sector", "sync"]);
    expect(s.code).toBe(0);
    expect(f.rog.machines.map((m) => `${m.name} ${m.target}`).sort()).toEqual([
      "macstudios-mac-studio macstudio@10.0.0.214",
      "prince-desktop princ@10.0.0.12",
    ]);
    const r = await fleetctl(f, f.rog, ["sector", "ls"]);
    expect(r.out.find((l) => l.startsWith("prince-desktop"))).toMatch(
      /connected\s+princ@10\.0\.0\.12/,
    );
    expect(r.out.find((l) => l.startsWith("macstudios-mac-studio"))).toMatch(
      /connected\s+macstudio@10\.0\.0\.214/,
    );
    // The PC and the Mac keep the .local names that work for them.
    expect(f.mac.machines.find((m) => m.id === "PC")?.target).toBe(
      "princ@PRINCE-Desktop.local",
    );
    expect(f.pc.machines.find((m) => m.id === "MAC")?.target).toBe(
      "macstudio@MacStudios-Mac-Studio.local",
    );
    // The ROG's own sync afterwards adds nothing new and fails nothing.
    const again = await fleetctl(f, f.rog, ["sector", "sync"]);
    expect(again.code).toBe(0);
    expect(again.out.filter((l) => /^(added|could not)/.test(l))).toEqual([]);
  });

  test("the ROG's own sync, run when it already holds the list, brings both in too", async () => {
    const f = b42Fleet();
    // The PC and the Mac shared with each other while the ROG was off.
    f.rog.online = false;
    await fleetctl(f, f.pc, ["sector", "sync"]);
    f.rog.online = true;
    // The ROG has the PC in its core (it was added from the PC's side) and syncs by itself.
    f.rog.machines = [view("PC", "prince-desktop", "princ@10.0.0.12")];
    const s = await fleetctl(f, f.rog, ["sector", "sync"]);
    expect(s.code).toBe(0);
    expect(s.out).toContain(
      "added macstudios-mac-studio (macstudio@10.0.0.214)",
    );
  });
});

describe("T191: a member this core cannot add says why", () => {
  test("the failed add's reason is kept, shown by memberRows, and cleared when the add works", async () => {
    const home = join(tmp, "t191");
    const rog = { id: "ROG", name: "rog" };
    let allow = false;
    const held: MachineView[] = [];
    const client = {
      call: async (method: string, p?: Record<string, unknown>) => {
        if (method === "machine.list") return { machines: [...held] };
        if (method === "machine.add") {
          if (!allow)
            throw rpcError(
              "unreachable",
              "cannot reach macstudio@10.0.0.214: Permission denied (publickey)",
            );
          held.push(view("MAC", p?.name as string, p?.target as string));
          return held[0];
        }
        throw new Error(`unexpected ${method}`);
      },
    } as unknown as Parameters<typeof applyRoster>[0];
    const incoming = observeCore(
      emptyRoster(),
      { id: "MAC", name: "macstudios-mac-studio" },
      [view("ROG", "rog", "prince@10.0.0.177")],
      1,
    );
    // The Mac records its way to itself through the PC's view of it.
    const fromPc = observeCore(
      emptyRoster(),
      { id: "PC", name: "prince-desktop" },
      [view("MAC", "macstudios-mac-studio", "macstudio@10.0.0.214")],
      2,
    );
    const first = await applyRoster(client, rog, {
      fleetHome: home,
      incoming: mergeRosters(incoming, fromPc),
      addresses: () => [],
      tailscale: () => undefined,
      now: () => 1000,
    });
    expect(first.failed.join("\n")).toContain("Permission denied");
    const rows = memberRows(
      first.roster,
      rog,
      first.machines,
      readAddFailures(home),
    );
    const mac = rows.find((r) => r.name === "macstudios-mac-studio");
    expect(mac?.how).toBe("waiting");
    expect(mac?.why).toContain("Permission denied (publickey)");
    expect(mac?.why).not.toBe("not added here yet: the next sync tries again");
    // Once the add works the note goes.
    allow = true;
    const second = await applyRoster(client, rog, {
      fleetHome: home,
      addresses: () => [],
      tailscale: () => undefined,
      now: () => 2000,
    });
    expect(second.failed).toEqual([]);
    expect(readAddFailures(home)).toEqual({});
  });
});
