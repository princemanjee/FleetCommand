// Task P10.SS1.SH1.T64: the fleet reaches a machine that has Tailscale by its Tailscale name when
// its home address does not answer. Each machine records its own Tailscale name in the member
// list; adding a member tries that name after every home address; and a member this core holds
// that is unreachable at its home address is moved to its Tailscale name when that name answers
// (and put back where it was if herdr-core will not take it). No real machine, core, ssh or
// Tailscale is touched.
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
  parseTailscaleName,
  type RosterMember,
  targetPort,
} from "../src/fleet-roster.ts";
import { type HcClient, HcRpcError } from "../src/herdr/client.ts";
import type { MachineView } from "../src/herdr/types.ts";

const tmp = mkdtempSync(join(tmpdir(), "fc-tailscale-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const pc = { id: "PC", name: "prince-desktop" };
const TS = "laptop-tp0nnl4l.tail3f217.ts.net";

function rogMember(): RosterMember {
  return {
    id: "ROG",
    name: "rog",
    removed: false,
    changed_ms: 0,
    changed_by: "prince-desktop",
    reach: { PC: { target: "prince@10.0.0.177", at_ms: 5 } },
    tailscale: { name: TS, at_ms: 9 },
  };
}

describe("Tailscale: each machine records its own Tailscale name", () => {
  test("the name comes from tailscale status --json, only while Tailscale is running", () => {
    const status = (state: string) =>
      JSON.stringify({
        BackendState: state,
        Self: { DNSName: "Prince-Desktop.tail3f217.ts.net." },
      });
    expect(parseTailscaleName(status("Running"))).toBe(
      "prince-desktop.tail3f217.ts.net",
    );
    expect(parseTailscaleName(status("Stopped"))).toBeUndefined();
    expect(parseTailscaleName("not json")).toBeUndefined();
  });

  test("recorded once, the newer name wins either way round, and it survives a round trip", () => {
    const a = noteTailscale(emptyRoster(), pc, "pc.ts.net", 100);
    expect(a.members[0]?.tailscale).toEqual({ name: "pc.ts.net", at_ms: 100 });
    expect(noteTailscale(a, pc, "pc.ts.net", 200)).toEqual(a);
    expect(noteTailscale(a, pc, undefined, 200)).toEqual(a);
    const b = noteTailscale(a, pc, "pc2.ts.net", 300);
    expect(mergeRosters(a, b).members[0]?.tailscale?.name).toBe("pc2.ts.net");
    expect(mergeRosters(b, a).members[0]?.tailscale?.name).toBe("pc2.ts.net");
    expect(parseRoster(JSON.parse(JSON.stringify(b)))).toEqual(b);
  });
});

describe("Tailscale: adding a member tries its Tailscale name last", () => {
  test("after the home address, with the same user and port", () => {
    const m: RosterMember = {
      ...rogMember(),
      reach: { MAC: { target: "prince@10.0.0.177:2222", at_ms: 5 } },
    };
    expect(candidateTargets(m, pc.id)).toEqual([
      "prince@10.0.0.177:2222",
      `prince@${TS}:2222`,
    ]);
    expect(targetPort(`prince@${TS}:2222`)).toBe(2222);
    expect(targetPort(`prince@${TS}`)).toBe(22);
  });
});

/** A fake core that holds the ROG at its home address, unreachable; machine.add answers per target. */
function coreWithRogAway(answers: Record<string, "ok" | "refuse">) {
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

describe("Tailscale: an unreachable member is moved to its Tailscale name", () => {
  const incoming = { schema_version: 1 as const, members: [rogMember()] };
  const base = {
    incoming,
    addresses: () => [],
    tailscale: () => "prince-desktop.tail3f217.ts.net",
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
      `rog did not answer at prince@10.0.0.177: reached by its Tailscale name (prince@${TS})`,
    ]);
    expect(r.failed).toEqual([]);
    expect(f.machines[0]?.state).toBe("connected");
    const rog = r.roster.members.find((m) => m.id === "ROG");
    expect(rog?.reach.PC?.target).toBe(`prince@${TS}`);
    // This machine's own Tailscale name is in the list for the others.
    expect(r.roster.members.find((m) => m.id === "PC")?.tailscale?.name).toBe(
      "prince-desktop.tail3f217.ts.net",
    );
  });

  test("its Tailscale name does not answer either: left as it is, nothing removed", async () => {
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

  test("herdr-core refuses the Tailscale name: put back at its home address, and said", async () => {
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
    expect(r.failed[0]).toContain("could not reach rog by its Tailscale name");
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
