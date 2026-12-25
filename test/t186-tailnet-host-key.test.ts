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
import { acceptHostKey, hostKeyArgs, hostKeyRefused } from "../src/host-key.ts";
import type { SshResult } from "../src/run-captured.ts";

const tmp = mkdtempSync(join(tmpdir(), "fc-t186-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const rog = { id: "ROG", name: "rog" };
const ROG_TS = {
  name: "laptop-tp0nnl4l.tail3f217.ts.net",
  ip: "100.106.214.69",
};
const MAC_IP = "100.66.11.52";
const MAC_TS = "macstudios-mac-studio.tail3f217.ts.net";
/** What this machine's own `tailscale status` lists: the Mac. */
const PEERS = [{ name: MAC_TS, ips: [MAC_IP, "fd7a:115c:a1e0::1234"] }];

function mac(): RosterMember {
  return {
    id: "MAC",
    name: "macstudios-mac-studio",
    removed: false,
    changed_ms: 0,
    changed_by: "prince-desktop",
    reach: {
      PC: { target: "macstudio@MacStudios-Mac-Studio.local", at_ms: 5 },
    },
    addresses: { list: ["10.0.0.214", MAC_IP], at_ms: 6 },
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

const homeTargets = [
  "macstudio@MacStudios-Mac-Studio.local",
  "macstudio@10.0.0.214",
];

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
      learnHostKey: async (t) => {
        learned.push(t);
        known.add(t);
        return true;
      },
    });
    expect(learned).toEqual([`macstudio@${MAC_IP}`]);
    expect(r.failed).toEqual([]);
    expect(r.done).toEqual([
      `added macstudios-mac-studio (macstudio@${MAC_IP})`,
    ]);
    expect(r.machines.map((m) => m.target)).toEqual([`macstudio@${MAC_IP}`]);
  });

  test("a home address is never trusted this way, even when it refuses for its host key", async () => {
    const known = new Set<string>();
    const f = fakeCore(known);
    const learned: string[] = [];
    const m = mac();
    delete m.tailscale;
    m.addresses = { list: ["10.0.0.214"], at_ms: 6 };
    const r = await applyRoster(f.client, rog, {
      fleetHome: join(tmp, "home-address"),
      incoming: { schema_version: 1, members: [m] },
      addresses: () => [ROG_TS.ip],
      tailscale: () => ROG_TS,
      tailscalePeers: () => PEERS,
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
    expect(r.tried).toContain("macstudio@192.168.1.50");
    expect(r.tried).toContain("macstudio@evil.example.com");
    expect(r.learned).toEqual([]);
  });

  test("a name and address of Tailscale's form that this machine's own Tailscale does not list are not believed", async () => {
    const r = await never(
      "not-listed",
      { name: "someone.tail9999.ts.net", ip: "100.99.9.9" },
      PEERS,
    );
    expect(r.tried).toContain("macstudio@100.99.9.9");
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
        { name: "other.tail3f217.ts.net", ips: [ROG_TS.ip] },
      ],
      learnHostKey: async (t) => {
        learned.push(t);
        return false;
      },
    });
    expect(f.added).toContain(`macstudio@${ROG_TS.ip}`);
    expect(learned).toEqual([`macstudio@${MAC_TS}`]);
  });

  test("what has the form of a Tailscale name or address", () => {
    for (const h of [
      MAC_TS,
      "MacStudio.Tail3f217.TS.net",
      "100.64.0.1",
      "100.127.255.254",
      MAC_IP,
      "fd7a:115c:a1e0::1234",
      "FD7A:115C:A1E0:ab12:4843:cd96:6258:b240",
    ])
      expect(tailscaleHost(h)).toBe(true);
    for (const h of [
      "192.168.1.50",
      "10.0.0.214",
      "100.63.255.255",
      "100.128.0.1",
      "100.66.11",
      "100.66.11.52.evil.example.com",
      "evil.example.com",
      "ts.net",
      ".ts.net",
      "evil.ts.net.example.com",
      "a b.ts.net",
      "-oProxyCommand=x.ts.net",
      "fd7a:115c:a1e1::1",
      "fe80::1",
      "MacStudios-Mac-Studio.local",
      "",
    ])
      expect(tailscaleHost(h)).toBe(false);
  });

  test("the peers this machine's own Tailscale lists", () => {
    const status = JSON.stringify({
      BackendState: "Running",
      Self: { DNSName: `${ROG_TS.name}.`, TailscaleIPs: [ROG_TS.ip] },
      Peer: {
        "nodekey:1": {
          DNSName: "MacStudios-Mac-Studio.tail3f217.ts.net.",
          TailscaleIPs: [MAC_IP, "FD7A:115C:A1E0::1234"],
        },
        "nodekey:2": { DNSName: "", TailscaleIPs: ["100.70.1.1", 7] },
        "nodekey:3": "not a peer",
      },
    });
    expect(parseTailscalePeers(status)).toEqual([
      { name: MAC_TS, ips: [MAC_IP, "fd7a:115c:a1e0::1234"] },
      { name: "", ips: ["100.70.1.1"] },
    ]);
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
      learnHostKey: async () => false,
    });
    expect(r.done).toEqual([]);
    expect(f.added.filter((t) => t === `macstudio@${MAC_IP}`)).toHaveLength(1);
    expect(r.failed[0]).toContain(`macstudio@${MAC_IP}: `);
  });

  test("a held member moved to Tailscale gets its key recorded there too", async () => {
    const known = new Set<string>();
    const f = fakeCore(known);
    f.machines.push({
      id: "MAC",
      name: "macstudios-mac-studio",
      host: "macstudios-mac-studio",
      target: "macstudio@10.0.0.214",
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
      dial: async (h) => h === MAC_IP,
      learnHostKey: async (t) => {
        learned.push(t);
        known.add(t);
        return true;
      },
    });
    expect(learned).toEqual([`macstudio@${MAC_IP}`]);
    expect(r.failed).toEqual([]);
    expect(r.machines.map((m) => m.target)).toEqual([`macstudio@${MAC_IP}`]);
  });
});

describe("T186: recording a host key", () => {
  test("ssh is asked to accept a new key only, never to ask, keeping the user and the port", () => {
    expect(hostKeyArgs(`macstudio@${MAC_IP}`)).toEqual([
      "-o",
      "BatchMode=yes",
      "-o",
      "ConnectTimeout=15",
      "-o",
      "StrictHostKeyChecking=accept-new",
      `macstudio@${MAC_IP}`,
      "exit",
    ]);
    expect(hostKeyArgs(`ssh://fleet@${MAC_IP}:2222`)).toEqual([
      "-o",
      "BatchMode=yes",
      "-o",
      "ConnectTimeout=15",
      "-o",
      "StrictHostKeyChecking=accept-new",
      "-p",
      "2222",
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
    ).toBe(false);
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
