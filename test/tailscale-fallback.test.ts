// Task P10.SS1.SH1.T64: the fleet reaches a machine that has Tailscale through Tailscale when its
// home address does not answer. Each machine records its own Tailscale name and address in the
// member list; adding a member tries them after every home address; and a member this core holds
// that is unreachable at its home address is moved to the first of them that answers (and put back
// where it was if herdr-core will not take it). The address is tried after the name because a
// tailnet with MagicDNS off (the owner's, 5 Dec 2026) gives names that do not resolve. No real
// machine, core, ssh or Tailscale is touched.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  applyRoster,
  candidateTargets,
  emptyRoster,
  mergeRosters,
  noteTailscale,
  parseRoster,
  parseTailscaleSelf,
  type RosterMember,
  targetPort,
} from "../src/fleet-roster.ts";
import { type HcClient, HcRpcError } from "../src/herdr/client.ts";
import type { MachineView } from "../src/herdr/types.ts";

const tmp = mkdtempSync(join(tmpdir(), "fc-tailscale-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const pc = { id: "PC", name: "prince-desktop" };
const TS = "laptop-tp0nnl4l.tail3f217.ts.net";
const IP = "100.106.214.69";

function rogMember(): RosterMember {
  return {
    id: "ROG",
    name: "rog",
    removed: false,
    changed_ms: 0,
    changed_by: "prince-desktop",
    reach: { PC: { target: "prince@10.0.0.177", at_ms: 5 } },
    tailscale: { name: TS, ip: IP, at_ms: 9 },
  };
}

describe("Tailscale: each machine records its own Tailscale name and address", () => {
  test("they come from tailscale status --json, only while Tailscale is running", () => {
    const status = (state: string) =>
      JSON.stringify({
        BackendState: state,
        Self: {
          DNSName: "Prince-Desktop.tail3f217.ts.net.",
          TailscaleIPs: ["fd7a:115c:a1e0::163a:5015", "100.122.80.20"],
        },
      });
    expect(parseTailscaleSelf(status("Running"))).toEqual({
      name: "prince-desktop.tail3f217.ts.net",
      ip: "100.122.80.20",
    });
    expect(parseTailscaleSelf(status("Stopped"))).toBeUndefined();
    expect(parseTailscaleSelf("not json")).toBeUndefined();
  });

  test("recorded once, the newer record wins either way round, and it survives a round trip", () => {
    const one = { name: "pc.ts.net", ip: "100.1.1.1" };
    const a = noteTailscale(emptyRoster(), pc, one, 100);
    expect(a.members[0]?.tailscale).toEqual({ ...one, at_ms: 100 });
    expect(noteTailscale(a, pc, { ...one }, 200)).toEqual(a);
    expect(noteTailscale(a, pc, undefined, 200)).toEqual(a);
    const b = noteTailscale(a, pc, { name: "pc.ts.net", ip: "100.2.2.2" }, 300);
    expect(mergeRosters(a, b).members[0]?.tailscale?.ip).toBe("100.2.2.2");
    expect(mergeRosters(b, a).members[0]?.tailscale?.ip).toBe("100.2.2.2");
    expect(parseRoster(JSON.parse(JSON.stringify(b)))).toEqual(b);
  });
});

describe("Tailscale: adding a member tries it through Tailscale last", () => {
  test("the name, then the address, after the home address, with the same user and port", () => {
    const m: RosterMember = {
      ...rogMember(),
      reach: { MAC: { target: "prince@10.0.0.177:2222", at_ms: 5 } },
    };
    expect(candidateTargets(m, pc.id)).toEqual([
      "prince@10.0.0.177:2222",
      `prince@${TS}:2222`,
      `prince@${IP}:2222`,
    ]);
    expect(targetPort(`prince@${TS}:2222`)).toBe(2222);
    expect(targetPort(`prince@${TS}`)).toBe(22);
  });
});

/** A fake core that holds the ROG at its home address, unreachable; machine.add answers per target. */
function coreWithRogAway(answers: Record<string, "ok">) {
  const machines: MachineView[] = [
    {
      id: "ROG",
      name: "rog",
      host: "laptop-tp0nnl4l",
      target: "prince@10.0.0.177",
      state: "unreachable",
      version: "0.7.3",
    },
  ];
  const calls: string[] = [];
  const client = {
    methodNames: () => [],
    hello: async () => ({ generation: 1 }),
    call: async (method: string, p: Record<string, unknown>) => {
      if (method === "machine.list") return { machines: [...machines] };
      if (method === "machine.rm") {
        calls.push(`rm ${p.machine}`);
        machines.splice(
          machines.findIndex((m) => m.name === p.machine),
          1,
        );
        return {};
      }
      if (method === "machine.add") {
        const target = p.target as string;
        calls.push(`add ${target}`);
        const home = target === "prince@10.0.0.177";
        if (!home && answers[target] !== "ok")
          throw new HcRpcError({
            code: -32000,
            message: `cannot reach ${target}`,
            data: { kind: "unreachable" },
          });
        const m: MachineView = {
          id: "ROG",
          name: p.name as string,
          host: "laptop-tp0nnl4l",
          target,
          state: home ? "unreachable" : "connected",
          version: "0.7.3",
        };
        machines.push(m);
        return m;
      }
      throw new Error(`unexpected ${method}`);
    },
  } as unknown as HcClient;
  return { client, calls, machines };
}

describe("Tailscale: an unreachable member is moved to its Tailscale name or address", () => {
  const incoming = { schema_version: 1 as const, members: [rogMember()] };
  const base = {
    incoming,
    addresses: () => [],
    // This machine's real Tailscale is never read.
    tailscalePeers: () => [],
    tailscale: () => ({
      name: "prince-desktop.tail3f217.ts.net",
      ip: "100.122.80.20",
    }),
  };

  test("its Tailscale name answers: moved there, and that is what this machine records", async () => {
    const f = coreWithRogAway({ [`prince@${TS}`]: "ok" });
    const dialled: string[] = [];
    const r = await applyRoster(f.client, pc, {
      ...base,
      fleetHome: join(tmp, "moved"),
      dial: async (h, p) => {
        dialled.push(`${h}:${p}`);
        return true;
      },
    });
    expect(dialled).toEqual([`${TS}:22`]);
    expect(f.calls).toEqual(["rm rog", `add prince@${TS}`]);
    expect(r.done).toEqual([
      `rog did not answer at prince@10.0.0.177: reached by Tailscale (prince@${TS})`,
    ]);
    expect(r.failed).toEqual([]);
    expect(f.machines[0]?.state).toBe("connected");
    const rog = r.roster.members.find((m) => m.id === "ROG");
    expect(rog?.reach.PC?.target).toBe(`prince@${TS}`);
    // This machine's own Tailscale name and address are in the list for the others.
    expect(r.roster.members.find((m) => m.id === "PC")?.tailscale).toEqual({
      name: "prince-desktop.tail3f217.ts.net",
      ip: "100.122.80.20",
      at_ms: expect.any(Number),
    });
  });

  test("its name does not resolve (MagicDNS off) but its Tailscale address answers: moved to the address", async () => {
    const f = coreWithRogAway({ [`prince@${IP}`]: "ok" });
    const r = await applyRoster(f.client, pc, {
      ...base,
      fleetHome: join(tmp, "by-address"),
      dial: async (h) => h === IP,
    });
    expect(f.calls).toEqual(["rm rog", `add prince@${IP}`]);
    expect(r.done).toEqual([
      `rog did not answer at prince@10.0.0.177: reached by Tailscale (prince@${IP})`,
    ]);
  });

  test("nothing answers through Tailscale either: left as it is, nothing removed", async () => {
    const f = coreWithRogAway({});
    const r = await applyRoster(f.client, pc, {
      ...base,
      fleetHome: join(tmp, "off"),
      dial: async () => false,
    });
    expect(f.calls).toEqual([]);
    expect(r.done).toEqual([]);
    expect(r.failed).toEqual([]);
  });

  test("herdr-core refuses it: put back at its home address, and said", async () => {
    const f = coreWithRogAway({});
    const r = await applyRoster(f.client, pc, {
      ...base,
      fleetHome: join(tmp, "refused"),
      dial: async () => true,
    });
    expect(f.calls).toEqual([
      "rm rog",
      `add prince@${TS}`,
      "add prince@10.0.0.177",
    ]);
    expect(f.machines.map((m) => m.target)).toEqual(["prince@10.0.0.177"]);
    expect(r.failed).toHaveLength(1);
    expect(r.failed[0]).toContain("could not reach rog through Tailscale");
    expect(r.failed[0]).toContain("(kept prince@10.0.0.177)");
  });

  test("a member reached at its home address is never moved", async () => {
    const f = coreWithRogAway({ [`prince@${TS}`]: "ok" });
    (f.machines[0] as MachineView).state = "connected";
    const r = await applyRoster(f.client, pc, {
      ...base,
      fleetHome: join(tmp, "home-ok"),
      dial: async () => true,
    });
    expect(f.calls).toEqual([]);
    expect(r.done).toEqual([]);
  });
});
