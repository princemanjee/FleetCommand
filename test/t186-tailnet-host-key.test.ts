// Task P10.SS1.SH1.T186: on the ROG laptop, away from the home network, `fleetctl fleet ls` showed every other
// machine "not added here yet" for good, and FleetView showed them all offline, while the PC showed them all alive.
// The only addresses that answer from there are the Tailscale ones, and herdr-core refused each with "Host key
// verification failed": ssh had never seen those machines at their Tailscale addresses, and herdr-core's ssh asks
// nothing. A sync now records the host key of a member's own Tailscale name or address (ssh's accept-new, which
// never replaces a key it already holds) and tries the add again. Only there, and only while this machine is on
// the tailnet: Tailscale has already proved who answers on a peer's address, while a home address guessed on a
// strange network could be anyone. No real machine, core or ssh is touched.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  applyRoster,
  parseTailscalePeers,
  type RosterMember,
  tailscaleHost,
} from "../src/fleet-roster.ts";
import { type HcClient, HcRpcError } from "../src/herdr/client.ts";
import type { MachineView } from "../src/herdr/types.ts";
import {
  acceptHostKey,
  hostKeyArgs,
  hostKeyCheckArgs,
  hostKeyRefused,
  hostKeyState,
} from "../src/host-key.ts";
import type { SshResult } from "../src/run-captured.ts";

const tmp = mkdtempSync(join(tmpdir(), "fc-t186-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const rog = { id: "ROG", name: "laptop" };
const ROG_TS = {
  name: "laptop.tail0000.ts.net",
  ip: "100.64.0.12",
};
const MAC_IP = "100.64.0.11";
const MAC_TS = "studio.tail0000.ts.net";
/** What this machine's own `tailscale status` lists: the Mac. */
const PEERS = [{ name: MAC_TS, ips: [MAC_IP, "fd7a:115c:a1e0::1234"] }];

function mac(): RosterMember {
  return {
    id: "MAC",
    name: "studio",
    removed: false,
    changed_ms: 0,
    changed_by: "desk",
    reach: {
      PC: { target: "tester@studio.local", at_ms: 5 },
    },
    addresses: { list: ["192.168.50.14", MAC_IP], at_ms: 6 },
    tailscale: { name: MAC_TS, ip: MAC_IP, at_ms: 7 },
  };
}

const REFUSED = "Host key verification failed.";

/**
 * A fake core: machine.add refuses every target whose host key is not known yet, and every target in
 * `dead` as unreachable (a home address on another network).
 */
function fakeCore(known: Set<string>, dead: string[] = []) {
  const machines: MachineView[] = [];
  const added: string[] = [];
  const client = {
    methodNames: () => [],
    hello: async () => ({ generation: 1 }),
    call: async (method: string, p: Record<string, unknown>) => {
      if (method === "machine.list") return { machines: [...machines] };
      if (method === "machine.rm") {
        const i = machines.findIndex((m) => m.name === p.machine);
        if (i >= 0) machines.splice(i, 1);
        return {};
      }
      if (method === "machine.add") {
        const target = p.target as string;
        added.push(target);
        if (dead.includes(target) || !known.has(target))
          throw new HcRpcError({
            code: -32000,
            message: `cannot reach ${target}: ${dead.includes(target) ? "Connection timed out" : REFUSED}`,
            data: { kind: "unreachable" },
          });
        const m: MachineView = {
          id: "MAC",
          name: p.name as string,
          host: p.name as string,
          target,
          state: "connected",
          version: "0.1.23",
        };
        machines.push(m);
        return m;
      }
      throw new Error(`unexpected ${method}`);
    },
  } as unknown as HcClient;
  return { client, added, machines };
}

const homeTargets = ["tester@studio.local", "tester@192.168.50.14"];

describe("T186: a member reached only through Tailscale is added although ssh never saw its key there", () => {
  test("the key of its Tailscale address is recorded, the add tried again, and the member kept there", async () => {
    const known = new Set<string>();
    const f = fakeCore(known, homeTargets);
    const learned: string[] = [];
    const r = await applyRoster(f.client, rog, {
      fleetHome: join(tmp, "learns"),
      incoming: { schema_version: 1, members: [mac()] },
      addresses: () => [ROG_TS.ip],
      tailscale: () => ROG_TS,
      tailscalePeers: () => PEERS,
      checkHostKey: async () => "unknown",
      learnHostKey: async (t) => {
        learned.push(t);
        known.add(t);
        return true;
      },
    });
    expect(learned).toEqual([`tester@${MAC_IP}`]);
    expect(r.failed).toEqual([]);
    expect(r.done).toEqual([`added studio (tester@${MAC_IP})`]);
    expect(r.machines.map((m) => m.target)).toEqual([`tester@${MAC_IP}`]);
  });

  test("a home address is never trusted this way, even when it refuses for its host key", async () => {
    const known = new Set<string>();
    const f = fakeCore(known);
    const learned: string[] = [];
    const m = mac();
    delete m.tailscale;
    m.addresses = { list: ["192.168.50.14"], at_ms: 6 };
    const r = await applyRoster(f.client, rog, {
      fleetHome: join(tmp, "home-address"),
      incoming: { schema_version: 1, members: [m] },
      addresses: () => [ROG_TS.ip],
      tailscale: () => ROG_TS,
      tailscalePeers: () => PEERS,
      checkHostKey: async () => "unknown",
      learnHostKey: async (t) => {
        learned.push(t);
        return true;
      },
    });
    expect(learned).toEqual([]);
    expect(r.failed).toHaveLength(1);
    expect(r.failed[0]).toContain(REFUSED);
  });

  // Independent review of P30.SS1.SH1.T69 (25 Dec): the member list is shared, so what it calls a member's
  // Tailscale name and address is another machine's word. It is believed only when it has the form of one and this
  // machine's own `tailscale status` lists it for one peer.
  const never = async (
    where: string,
    tailscale: { name: string; ip?: string },
    peers: { name: string; ips: string[] }[],
  ) => {
    const f = fakeCore(new Set());
    const learned: string[] = [];
    const m = mac();
    m.tailscale = { ...tailscale, at_ms: 7 };
    const r = await applyRoster(f.client, rog, {
      fleetHome: join(tmp, where),
      incoming: { schema_version: 1, members: [m] },
      addresses: () => [ROG_TS.ip],
      tailscale: () => ROG_TS,
      tailscalePeers: () => peers,
      checkHostKey: async () => "unknown",
      learnHostKey: async (t) => {
        learned.push(t);
        return true;
      },
    });
    expect(r.done).toEqual([]);
    return { learned, tried: f.added };
  };

  test("a list that calls a home address or any other name a member's Tailscale one is not believed", async () => {
    const r = await never(
      "not-tailscale",
      { name: "192.168.1.50", ip: "evil.example.com" },
      // Even were they listed: neither is a Tailscale name or address.
      [{ name: "192.168.1.50", ips: ["evil.example.com"] }],
    );
    expect(r.tried).toContain("tester@192.168.1.50");
    expect(r.tried).toContain("tester@evil.example.com");
    expect(r.learned).toEqual([]);
  });

  test("a name and address of Tailscale's form that this machine's own Tailscale does not list are not believed", async () => {
    const r = await never(
      "not-listed",
      { name: "someone.tail9999.ts.net", ip: "100.99.9.9" },
      PEERS,
    );
    expect(r.tried).toContain("tester@100.99.9.9");
    expect(r.learned).toEqual([]);
  });

  test("an address that belongs to another machine of the tailnet is not believed for this member", async () => {
    const f = fakeCore(new Set());
    const learned: string[] = [];
    const m = mac();
    m.tailscale = { name: MAC_TS, ip: ROG_TS.ip, at_ms: 7 };
    await applyRoster(f.client, rog, {
      fleetHome: join(tmp, "other-peer"),
      incoming: { schema_version: 1, members: [m] },
      addresses: () => [ROG_TS.ip],
      tailscale: () => ROG_TS,
      tailscalePeers: () => [
        ...PEERS,
        { name: "other.tail0000.ts.net", ips: [ROG_TS.ip] },
      ],
      checkHostKey: async () => "unknown",
      learnHostKey: async (t) => {
        learned.push(t);
        return false;
      },
    });
    expect(f.added).toContain(`tester@${ROG_TS.ip}`);
    expect(learned).toEqual([`tester@${MAC_TS}`]);
  });

  test("what has the form of a Tailscale name or address", () => {
    for (const h of [
      MAC_TS,
      "Studio.Tail0000.TS.net",
      "100.64.0.1",
      "100.127.255.254",
      MAC_IP,
      "fd7a:115c:a1e0::1234",
      "FD7A:115C:A1E0:ab12:4843:cd96:6258:b240",
    ])
      expect(tailscaleHost(h)).toBe(true);
    for (const h of [
      "192.168.1.50",
      "192.168.50.14",
      "100.63.255.255",
      "100.128.0.1",
      "100.66.11",
      "100.64.0.11.evil.example.com",
      "evil.example.com",
      "ts.net",
      ".ts.net",
      "evil.ts.net.example.com",
      "a b.ts.net",
      "-oProxyCommand=x.ts.net",
      "fd7a:115c:a1e1::1",
      "fe80::1",
      "studio.local",
      "",
    ])
      expect(tailscaleHost(h)).toBe(false);
  });

  test("a key that changed at one Tailscale address stops every address of that machine, and says so", async () => {
    const f = fakeCore(new Set());
    const learned: string[] = [];
    const checked: string[] = [];
    const r = await applyRoster(f.client, rog, {
      fleetHome: join(tmp, "changed-stops-all"),
      incoming: { schema_version: 1, members: [mac()] },
      addresses: () => [ROG_TS.ip],
      tailscale: () => ROG_TS,
      tailscalePeers: () => PEERS,
      // The key held for the name differs; the address, tried first, has none yet and would be recorded fresh.
      checkHostKey: async (t) => {
        checked.push(t);
        return t.endsWith(MAC_TS) ? "changed" : "unknown";
      },
      learnHostKey: async (t) => {
        learned.push(t);
        return true;
      },
    });
    // The home addresses are looked at as each is refused (task P30.SS1.SH1.T78). Of the Tailscale ones the name is
    // looked at first; once it is found changed nothing more is asked.
    expect(checked).toEqual(["tester@studio.local", `tester@${MAC_TS}`]);
    // Nothing was recorded, the address was not tried a second time, and the name not at all.
    expect(learned).toEqual([]);
    expect(f.added.filter((t) => t === `tester@${MAC_IP}`)).toHaveLength(1);
    expect(f.added).not.toContain(`tester@${MAC_TS}`);
    expect(r.done).toEqual([]);
    expect(r.failed).toHaveLength(1);
    expect(r.failed[0]).toContain(
      `the host key recorded for ${MAC_TS} has changed`,
    );
    expect(r.failed[0]).toContain("no other address of studio was tried");
  });

  test("a key ssh itself finds changed while recording stops the rest the same way", async () => {
    const f = fakeCore(new Set());
    const learned: string[] = [];
    const r = await applyRoster(f.client, rog, {
      fleetHome: join(tmp, "changed-while-recording"),
      incoming: { schema_version: 1, members: [mac()] },
      addresses: () => [ROG_TS.ip],
      tailscale: () => ROG_TS,
      tailscalePeers: () => PEERS,
      checkHostKey: async () => "unreached",
      learnHostKey: async (t) => {
        learned.push(t);
        return "changed";
      },
    });
    expect(learned).toEqual([`tester@${MAC_IP}`]);
    expect(f.added).not.toContain(`tester@${MAC_TS}`);
    expect(r.failed[0]).toContain(
      `the host key recorded for ${MAC_IP} has changed`,
    );
  });

  test("looking at a held key records nothing and tells held, unknown, changed and not reached apart", async () => {
    const answer = (r: Partial<SshResult>) => async () =>
      ({ code: 0, stdout: "", stderr: "", ...r }) as SshResult;
    const argv = hostKeyCheckArgs(`ssh://tester@${MAC_IP}:2222`);
    expect(argv).toContain("StrictHostKeyChecking=yes");
    expect(argv).not.toContain("StrictHostKeyChecking=accept-new");
    expect(argv).toContain("ForwardAgent=no");
    expect(argv.slice(-3)).toEqual(["--", `tester@${MAC_IP}`, "exit"]);
    const state = (r: Partial<SshResult>) =>
      hostKeyState(`tester@${MAC_IP}`, answer(r));
    expect(await state({ code: 0 })).toBe("held");
    expect(
      await state({
        code: 255,
        stderr: "tester@x: Permission denied (publickey).",
      }),
    ).toBe("held");
    expect(
      await state({
        code: 255,
        stderr: `No ED25519 host key is known for ${MAC_IP} and you have requested strict checking.\n${REFUSED}`,
      }),
    ).toBe("unknown");
    expect(
      await state({
        code: 255,
        stderr: `@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @\n${REFUSED}`,
      }),
    ).toBe("changed");
    expect(await state({ code: 255, stderr: REFUSED })).toBe("changed");
    expect(
      await state({
        code: 255,
        stderr: `ssh: connect to host ${MAC_IP} port 22: Connection timed out`,
      }),
    ).toBe("unreached");
    expect(await state({ code: 124, timedOut: true })).toBe("unreached");
    expect(await hostKeyState("-oProxyCommand=calc", answer({ code: 0 }))).toBe(
      "unreached",
    );
  });

  const peer = (
    name: string,
    ip: string,
    over: Record<string, unknown>,
  ): Record<string, unknown> => ({
    DNSName: `${name}.tail0000.ts.net.`,
    TailscaleIPs: [ip],
    UserID: 42,
    ShareeNode: false,
    ExitNode: false,
    ExitNodeOption: false,
    Tags: null,
    ...over,
  });

  test("the peers this machine's own Tailscale lists", () => {
    const status = JSON.stringify({
      BackendState: "Running",
      Self: {
        DNSName: `${ROG_TS.name}.`,
        TailscaleIPs: [ROG_TS.ip],
        UserID: 42,
      },
      Peer: {
        "nodekey:1": {
          DNSName: "Studio.Tail0000.ts.net.",
          TailscaleIPs: [MAC_IP, "FD7A:115C:A1E0::1234"],
          UserID: 42,
          ShareeNode: false,
          ExitNode: false,
          ExitNodeOption: false,
          Tags: null,
        },
        "nodekey:2": {
          DNSName: "",
          TailscaleIPs: ["100.70.1.1", 7],
          UserID: 42,
        },
        "nodekey:3": "not a peer",
        // Third review (25 Dec): only this account's own plain machines count. Not another account's machine,
        // one shared in, a tagged one, an exit node, or one whose owner is not said.
        "nodekey:4": peer("other-account", "100.70.1.4", { UserID: 43 }),
        "nodekey:5": peer("shared-in", "100.70.1.5", { ShareeNode: true }),
        "nodekey:6": peer("tagged", "100.70.1.6", { Tags: ["tag:server"] }),
        "nodekey:7": peer("exit-in-use", "100.70.1.7", { ExitNode: true }),
        "nodekey:8": peer("exit-offered", "100.70.1.8", {
          ExitNodeOption: true,
        }),
        "nodekey:9": {
          DNSName: "no-owner.tail0000.ts.net.",
          TailscaleIPs: ["100.70.1.9"],
        },
      },
    });
    expect(parseTailscalePeers(status)).toEqual([
      { name: MAC_TS, ips: [MAC_IP, "fd7a:115c:a1e0::1234"] },
      { name: "", ips: ["100.70.1.1"] },
    ]);
    // Without this machine's own owner in the answer, nobody is its own.
    const noSelf = JSON.parse(status) as { Self: { UserID?: number } };
    delete noSelf.Self.UserID;
    expect(parseTailscalePeers(JSON.stringify(noSelf))).toEqual([]);
    expect(
      parseTailscalePeers(JSON.stringify({ BackendState: "Stopped" })),
    ).toEqual([]);
    expect(parseTailscalePeers("not json")).toEqual([]);
  });

  test("not while this machine is off the tailnet: an address in Tailscale's range could then be anyone's", async () => {
    const f = fakeCore(new Set(), homeTargets);
    const learned: string[] = [];
    const r = await applyRoster(f.client, rog, {
      fleetHome: join(tmp, "off-tailnet"),
      incoming: { schema_version: 1, members: [mac()] },
      addresses: () => ["192.168.1.20"],
      tailscale: () => undefined,
      checkHostKey: async () => "unknown",
      learnHostKey: async (t) => {
        learned.push(t);
        return true;
      },
    });
    expect(learned).toEqual([]);
    expect(r.done).toEqual([]);
    expect(r.failed[0]).toContain(REFUSED);
  });

  test("a key ssh will not record (it changed) leaves the refusal as it was, with no second try", async () => {
    const f = fakeCore(new Set(), homeTargets);
    const r = await applyRoster(f.client, rog, {
      fleetHome: join(tmp, "changed-key"),
      incoming: { schema_version: 1, members: [mac()] },
      addresses: () => [ROG_TS.ip],
      tailscale: () => ROG_TS,
      tailscalePeers: () => PEERS,
      checkHostKey: async () => "unknown",
      learnHostKey: async () => false,
    });
    expect(r.done).toEqual([]);
    expect(f.added.filter((t) => t === `tester@${MAC_IP}`)).toHaveLength(1);
    expect(r.failed[0]).toContain(`tester@${MAC_IP}: `);
  });

  test("a held member moved to Tailscale gets its key recorded there too", async () => {
    const known = new Set<string>();
    const f = fakeCore(known);
    f.machines.push({
      id: "MAC",
      name: "studio",
      host: "studio",
      target: "tester@192.168.50.14",
      state: "unreachable",
      version: "0.1.23",
    });
    const learned: string[] = [];
    const r = await applyRoster(f.client, rog, {
      fleetHome: join(tmp, "move"),
      incoming: { schema_version: 1, members: [mac()] },
      addresses: () => [ROG_TS.ip],
      tailscale: () => ROG_TS,
      tailscalePeers: () => PEERS,
      checkHostKey: async () => "unknown",
      // The key that answers there is the one held for the home address (task P32.SS1.SH2.T72).
      sameHostKey: async () => "same",
      dial: async (h) => h === MAC_IP,
      learnHostKey: async (t) => {
        learned.push(t);
        known.add(t);
        return true;
      },
    });
    expect(learned).toEqual([`tester@${MAC_IP}`]);
    expect(r.failed).toEqual([]);
    expect(r.machines.map((m) => m.target)).toEqual([`tester@${MAC_IP}`]);
  });
});

describe("T186: recording a host key", () => {
  test("ssh is asked to accept a new key only, never to ask, keeping the user and the port", () => {
    expect(hostKeyArgs(`tester@${MAC_IP}`)).toEqual([
      "-o",
      "BatchMode=yes",
      "-o",
      "ConnectTimeout=15",
      "-o",
      "StrictHostKeyChecking=accept-new",
      "-o",
      "ForwardAgent=no",
      "-o",
      "ClearAllForwardings=yes",
      "--",
      `tester@${MAC_IP}`,
      "exit",
    ]);
    expect(hostKeyArgs(`ssh://fleet@${MAC_IP}:2222`)).toEqual([
      "-o",
      "BatchMode=yes",
      "-o",
      "ConnectTimeout=15",
      "-o",
      "StrictHostKeyChecking=accept-new",
      "-o",
      "ForwardAgent=no",
      "-o",
      "ClearAllForwardings=yes",
      "-p",
      "2222",
      "--",
      `fleet@${MAC_IP}`,
      "exit",
    ]);
  });

  test("what counts as a refusal for the host key", () => {
    expect(hostKeyRefused(`cannot reach x: ${REFUSED}`)).toBe(true);
    expect(
      hostKeyRefused("WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!"),
    ).toBe(true);
    expect(hostKeyRefused("Connection timed out")).toBe(false);
  });

  test("recorded when ssh got past the key, whatever the remote command did; not when ssh refused it", async () => {
    const answer = (r: Partial<SshResult>) => async () =>
      ({ code: 0, stdout: "", stderr: "", ...r }) as SshResult;
    expect(
      await acceptHostKey(
        "a@100.1.1.1",
        answer({ stderr: "Warning: Permanently added '100.1.1.1'" }),
      ),
    ).toBe(true);
    expect(
      await acceptHostKey(
        "a@100.1.1.1",
        answer({ code: 255, stderr: "Permission denied (publickey)." }),
      ),
    ).toBe(true);
    expect(
      await acceptHostKey(
        "a@100.1.1.1",
        answer({ code: 255, stderr: REFUSED }),
      ),
    ).toBe("changed");
    expect(
      await acceptHostKey(
        "a@100.1.1.1",
        answer({
          code: 255,
          stderr:
            "ssh: connect to host 100.1.1.1 port 22: Connection timed out",
        }),
      ),
    ).toBe(false);
    expect(
      await acceptHostKey("a@100.1.1.1", answer({ code: 124, timedOut: true })),
    ).toBe(false);
  });
});
