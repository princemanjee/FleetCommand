// Task P32.SS1.SH2.T72: a machine that does not answer on its address is tried on its Tailscale address before it is
// called offline. Every machine and address here is made up; no core, ssh or Tailscale is touched.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// @ts-expect-error: a page module, no types
import { readFleet } from "../mods/fleet-view/fleetroster.js";
import {
  applyRoster,
  memberRows,
  readRoster,
  writeRoster,
} from "../src/fleet-roster.ts";
import type { HcClient } from "../src/herdr/client.ts";
import type { MachineView } from "../src/herdr/types.ts";
import { sameHostKey } from "../src/host-key.ts";
import { aliasStands } from "../src/local-route.ts";
import { reachedHost, storeNow, writeJoin } from "../src/livestore-health.ts";
import {
  reachAddress,
  reachStore,
  tailnetHosts,
} from "../src/second-address.ts";

const tmp = mkdtempSync(join(tmpdir(), "fc-second-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const FIRST = "192.0.2.10";
const SECOND = "100.64.0.7";
const NAME = "made-up-box.example.ts.net";
const PEERS = [{ name: NAME, ips: [SECOND] }];

describe("reaching a made-up machine", () => {
  const go = (
    answers: string[],
    key: "same" | "differs" | "unknown" = "same",
  ) =>
    reachAddress({
      first: FIRST,
      port: 22,
      names: ["made-up-box"],
      peers: () => PEERS,
      dial: async (h) => answers.includes(h),
      key: async () => key,
    });

  test("its first address answers: used, Tailscale is not asked", async () => {
    let asked = 0;
    const r = await reachAddress({
      first: FIRST,
      port: 22,
      names: ["made-up-box"],
      peers: () => {
        asked++;
        return PEERS;
      },
      dial: async () => true,
    });
    expect(r).toEqual({ via: "first", host: FIRST });
    expect(asked).toBe(0);
  });

  test("the first does not answer: reached on the second", async () => {
    expect(await go([SECOND])).toEqual({ via: "tailscale", host: SECOND });
  });

  test("both silent: offline", async () => {
    expect(await go([])).toEqual({ via: "offline" });
  });

  test("a host key that differs, or none already known, is refused", async () => {
    expect((await go([SECOND], "differs")).via).toBe("refused");
    expect((await go([SECOND], "unknown")).via).toBe("refused");
  });

  test("the peer is matched by the machine's name, and two of one name match none", () => {
    expect(tailnetHosts(["Made_Up-Box.local"], PEERS)).toEqual([SECOND, NAME]);
    expect(tailnetHosts(["other"], PEERS)).toEqual([]);
    expect(
      tailnetHosts(["made-up-box"], [...PEERS, { name: NAME, ips: [] }]),
    ).toEqual([]);
  });
});

describe("the host key already known", () => {
  const ssh = (stderr: string) => {
    const seen: string[][] = [];
    return {
      seen,
      run: async (argv: string[]) => {
        seen.push(argv);
        return { code: 255, stdout: "", stderr };
      },
    };
  };

  test("looked at under the first address's entry, accepting nothing", async () => {
    const s = ssh("Permission denied (publickey).");
    expect(await sameHostKey(`u@${SECOND}`, FIRST, s.run)).toBe("same");
    expect(s.seen[0]).toContain(`HostKeyAlias=${FIRST}`);
    expect(s.seen[0]).toContain("StrictHostKeyChecking=yes");
  });

  test("another key answers: differs", async () => {
    const s = ssh("REMOTE HOST IDENTIFICATION HAS CHANGED!");
    expect(await sameHostKey(`u@${SECOND}`, FIRST, s.run)).toBe("differs");
  });
});

const ME = { id: "ME", name: "desk" };
const BOX = "made-up-box";

/** A core holding one machine; adding it at a silent address fails, as herdr-core's dial would. */
function fakeCore(target: string, state: string, answers: () => string[]) {
  let machine: MachineView | undefined = {
    id: "BOX",
    name: BOX,
    host: BOX,
    state,
    target,
    version: "1",
  };
  const calls: string[] = [];
  const client = {
    call: async (method: string, p: { target?: string }) => {
      if (method === "machine.list")
        return { machines: machine ? [machine] : [] };
      calls.push(`${method} ${p.target ?? ""}`.trim());
      if (method === "machine.rm") machine = undefined;
      if (method === "machine.add") {
        const t = p.target as string;
        if (!answers().some((h) => t.endsWith(h))) throw new Error("no answer");
        machine = {
          id: "BOX",
          name: BOX,
          host: BOX,
          state: "connected",
          target: t,
          version: "1",
        };
      }
      return {};
    },
  } as unknown as HcClient;
  return { client, calls, now: () => machine };
}

function options(
  home: string,
  answers: () => string[],
  key: "same" | "differs" = "same",
) {
  return {
    fleetHome: join(tmp, home),
    addresses: () => [],
    tailscale: () => ({ name: "desk.example.ts.net" }),
    tailscalePeers: () => PEERS,
    liveStore: () => null,
    dial: async (h: string) => answers().includes(h),
    checkHostKey: async () => "held" as const,
    sameHostKey: async () => key,
    learnHostKey: async () => true,
  };
}

describe("the machines this core holds", () => {
  test("silent at its address: moved to Tailscale, said plainly, and moved back once the first answers", async () => {
    let answers = [SECOND];
    const core = fakeCore(`u@${FIRST}`, "unreachable", () => answers);
    const o = options("move", () => answers);

    const r = await applyRoster(core.client, ME, o);
    expect(r.failed).toEqual([]);
    expect(core.now()?.target).toBe(`u@${SECOND}`);
    expect(r.done[0]).toContain("reached by Tailscale");
    expect(memberRows(r.roster, ME, r.machines)[1]?.by_tailscale).toBe(true);
    const page = readFleet(
      JSON.stringify(readRoster(o.fleetHome)),
      JSON.stringify({ at_ms: 1, self: { name: ME.name }, members: {} }),
    );
    expect(
      page?.members.find((m: { name: string }) => m.name === BOX)?.byTailscale,
    ).toBe(true);

    // The first is still silent: it stays where it is.
    await applyRoster(core.client, ME, o);
    expect(core.now()?.target).toBe(`u@${SECOND}`);

    answers = [SECOND, FIRST];
    const back = await applyRoster(core.client, ME, o);
    expect(core.now()?.target).toBe(`u@${FIRST}`);
    expect(memberRows(back.roster, ME, back.machines)[1]?.by_tailscale).toBe(
      undefined,
    );
  });

  test("another key answers at the Tailscale address: refused, nothing removed", async () => {
    const answers = () => [SECOND];
    const core = fakeCore(`u@${FIRST}`, "unreachable", answers);
    const r = await applyRoster(
      core.client,
      ME,
      options("differs", answers, "differs"),
    );
    expect(core.calls).toEqual([]);
    expect(r.failed[0]).toContain("key");
  });

  test("both silent: left as it is, until the second answers", async () => {
    let answers: string[] = [];
    const core = fakeCore(`u@${FIRST}`, "unreachable", () => answers);
    const o = options("silent", () => answers);
    await applyRoster(core.client, ME, o);
    expect(core.calls).toEqual([]);
    answers = [SECOND];
    await applyRoster(core.client, ME, o);
    expect(core.now()?.target).toBe(`u@${SECOND}`);
  });

  test("with no Tailscale here nothing changes, and with it the machine is reached", async () => {
    const answers = () => [SECOND];
    const core = fakeCore(`u@${FIRST}`, "unreachable", answers);
    const o = options("none", answers);
    await applyRoster(core.client, ME, { ...o, tailscale: () => undefined });
    expect(core.calls).toEqual([]);
    await applyRoster(core.client, ME, o);
    expect(core.now()?.target).toBe(`u@${SECOND}`);
  });
});

describe("the live store", () => {
  const home = join(tmp, "store");
  const store = () => {
    writeJoin(home, {
      machine: "desk",
      hub: BOX,
      host: FIRST,
      tcpPort: 4222,
      wsPort: 8080,
      joinedAt: "",
    });
    writeRoster({ schema_version: 1, members: [] }, home);
  };

  test("its address is silent: the Tailscale one is used, and the first is tried again later", async () => {
    store();
    let answers = [SECOND];
    let now = 1_000;
    const dialled: string[] = [];
    const deps = {
      peers: () => PEERS,
      dial: async (h: string) => {
        dialled.push(h);
        return answers.includes(h);
      },
      now: () => now,
    };
    await reachStore(home, deps);
    expect(storeNow(home)?.host).toBe(SECOND);
    expect(reachedHost(home, FIRST)).toBe(SECOND);

    // Within the round the first is not dialled again.
    answers = [SECOND, FIRST];
    dialled.length = 0;
    await reachStore(home, deps);
    expect(dialled).toEqual([]);

    now += 10 * 60_000;
    await reachStore(home, deps);
    expect(storeNow(home)?.host).toBe(FIRST);
  });

  test("both silent: the first address stays", async () => {
    store();
    await reachStore(home, { peers: () => PEERS, dial: async () => false });
    expect(storeNow(home)?.host).toBe(FIRST);
  });
});

describe("the ssh forward to a Sector's service", () => {
  test("the ssh settings' name gives way only when it is silent and the core goes by Tailscale", async () => {
    const silent = async () => false;
    expect(await aliasStands(BOX, `u@${SECOND}`, silent)).toBe(false);
    expect(await aliasStands(BOX, `u@${SECOND}`, async () => true)).toBe(true);
    expect(await aliasStands(BOX, `u@${FIRST}`, silent)).toBe(true);
  });
});
