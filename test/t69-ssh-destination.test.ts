// Independent review of task P30.SS1.SH1.T69 (25 Dec 2026): a destination that starts with `-` reached ssh as an
// option, so a member list naming `-oProxyCommand=...` as a machine's address could run a program here. Every ssh
// call that takes a destination from somewhere else now refuses one whose user or host starts with `-` or that holds
// a space, and puts `--` before it. No ssh is run here; every name and address is made up.
import { describe, expect, test } from "bun:test";
import { hindsightTunnelArgv } from "../src/hindsight.ts";
import { acceptHostKey, hostKeyArgs } from "../src/host-key.ts";
import { type LocalRoute, openTunnel } from "../src/local-route.ts";
import { sshTunnelArgv } from "../src/memory-remote.ts";
import { previewSshArgv } from "../src/preview.ts";
import { spawnSshTunnel } from "../src/providers.ts";
import type { SshResult } from "../src/run-captured.ts";
import { runSectorCommand } from "../src/sector.ts";
import type { SshCall } from "../src/sector-add.ts";
import {
  safeSshDestination,
  sshDestinationArgs,
  sshDestinationProblem,
} from "../src/ssh-target.ts";

const BAD = [
  "-oProxyCommand=touch /tmp/owned",
  "-oProxyCommand=calc",
  "-F/tmp/config",
  "tester@-oProxyCommand=calc",
  "-ltester@studio.example",
  "tester@studio.example -oProxyCommand=calc",
  "tester @studio.example",
  "tester@studio.example\n-oProxyCommand=calc",
  "tester@",
  "@studio.example",
  "",
];
const GOOD = [
  "tester@studio.example",
  "studio",
  "tester@100.64.0.11",
  "tester@[fd7a:115c:a1e0::11]",
  "a-b@c-d.example",
];

/** Where the destination stands in an ssh argument list: straight after `--`. */
const destinationOf = (argv: string[]) => argv[argv.indexOf("--") + 1];

describe("T69: an ssh destination never reaches ssh as an option", () => {
  test("a user or host that starts with - or holds a space is refused, a plain one is not", () => {
    for (const d of BAD) {
      expect(sshDestinationProblem(d)).toBeString();
      expect(() => safeSshDestination(d)).toThrow();
      expect(() => sshDestinationArgs(d)).toThrow();
    }
    for (const d of GOOD) {
      expect(sshDestinationProblem(d)).toBeUndefined();
      expect(sshDestinationArgs(d)).toEqual(["--", d]);
    }
  });

  test("recording a host key: -- before the target, and no ssh at all for a target that could be an option", async () => {
    const argv = hostKeyArgs("tester@100.64.0.11:2222");
    expect(argv.slice(-3)).toEqual(["--", "tester@100.64.0.11", "exit"]);
    expect(argv.indexOf("-p")).toBeLessThan(argv.indexOf("--"));
    for (const d of BAD) {
      expect(() => hostKeyArgs(d)).toThrow();
      expect(() => hostKeyArgs(`ssh://${d}:22`)).toThrow();
      let ran = 0;
      const recorded = await acceptHostKey(d, async (): Promise<SshResult> => {
        ran++;
        return { code: 0, stdout: "", stderr: "" };
      });
      expect(recorded).toBe(false);
      expect(ran).toBe(0);
    }
  });

  test("the forwards (preview and term serve, the memory hub, Hindsight) do the same", () => {
    const remote = { host: "127.0.0.1", port: 8765 };
    const builders: ((dest: string) => string[])[] = [
      (d) => previewSshArgv(d, 5173, 3000),
      (d) => sshTunnelArgv(d, 5555, remote),
      (d) => hindsightTunnelArgv(d, 5555, remote),
    ];
    for (const build of builders) {
      const argv = build("tester@studio.example");
      expect(argv.slice(-2)).toEqual(["--", "tester@studio.example"]);
      for (const d of BAD) expect(() => build(d)).toThrow();
    }
    // Hindsight's takes a port: it goes before `--`, and what is left is still checked.
    const withPort = hindsightTunnelArgv(
      "ssh://tester@studio.example:2222",
      5555,
      remote,
    );
    expect(withPort.slice(-2)).toEqual(["--", "tester@studio.example"]);
    expect(withPort[withPort.indexOf("-p") + 1]).toBe("2222");
    expect(() =>
      hindsightTunnelArgv("ssh://-oProxyCommand=calc:22", 5555, remote),
    ).toThrow();
  });

  test("fleetctl sector add puts -- before the target and runs nothing for one that could be an option", async () => {
    const run = async (target: string) => {
      const calls: SshCall[] = [];
      const err: string[] = [];
      const code = await runSectorCommand(["add", target], {
        out: () => {},
        err: (l) => err.push(l),
        connect: async () => {
          throw new Error("no core in this test");
        },
        ssh: async (c) => {
          calls.push(c);
          return { code: 255, stdout: "", stderr: "ssh: no route" };
        },
      });
      return { code, calls, err: err.join("\n") };
    };
    const good = await run("tester@studio.example:2222");
    expect(good.calls.length).toBeGreaterThan(0);
    for (const c of good.calls) {
      expect(destinationOf(c.argv)).toBe("tester@studio.example");
      expect(c.argv.indexOf("-p")).toBeLessThan(c.argv.indexOf("--"));
    }
    for (const d of [
      "tester@-oProxyCommand=calc",
      "tester@studio.example -oProxyCommand=calc",
      "tester@-oProxyCommand=calc:22",
    ]) {
      const bad = await run(d);
      expect(bad.code).toBe(1);
      expect(bad.calls).toEqual([]);
      expect(bad.err).toContain("cannot be used as an ssh destination");
    }
  });

  test("the forward to a model server on another machine: -- before the destination, none for one that could be an option", async () => {
    const forward = async (target: string) => {
      const ran: string[][] = [];
      const client = {
        call: (async (method: string, params: { argv?: string[] }) => {
          if (method === "machine.list")
            return { machines: [{ name: "studio", target }] };
          if (method === "terminal.run") {
            ran.push(params.argv ?? []);
            return { address: "t1" };
          }
          return {};
        }) as never,
      };
      const route = {
        on: "studio",
        server: "http://127.0.0.1:8000/v1",
      } as LocalRoute;
      const opened = await openTunnel(client, route, {
        sleep: async () => {},
        now: () => 0,
        freePort: async () => 54321,
        accepts: async () => true,
        sshAlias: () => false,
      }).then(
        () => true,
        () => false,
      );
      return { opened, ran };
    };
    const good = await forward("tester@studio.example");
    expect(good.opened).toBe(true);
    expect(good.ran[0]?.slice(-2)).toEqual(["--", "tester@studio.example"]);
    for (const d of ["-oProxyCommand=calc", "tester@studio.example -oX=y"]) {
      const bad = await forward(d);
      expect(bad.opened).toBe(false);
      expect(bad.ran).toEqual([]);
    }
  });

  test("the forward to a provider's server takes no destination that could be an option", async () => {
    for (const d of ["-oProxyCommand=calc", "studio.example -oX=y", ""])
      await expect(spawnSshTunnel(d, "8000")).rejects.toThrow(
        "cannot be used as an ssh destination",
      );
  });
});
