// Bug B42: the ROG laptop could not add the PC and the Mac. (1) The shared member list gave their
// addresses as PRINCE-Desktop.local and MacStudios-Mac-Studio.local, which do not resolve on the
// ROG, and sync tried only that one address. Each machine now records its own network addresses and
// sync tries every address a member is known by, keeping the first that works here. (2) `sector add`
// run on the ROG inside a non-interactive ssh session hung for good: Win32-OpenSSH's ssh.exe never
// exits there while its stderr is a pipe. Captured output now goes to files, and every ssh run and
// herdr-core call has a time limit that ends with a message. No real machine, core or ssh is touched.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  applyRoster,
  candidateTargets,
  emptyRoster,
  mergeRosters,
  noteAddresses,
  observeCore,
  parseRoster,
  type RosterMember,
  withHost,
} from "../src/fleet-roster.ts";
import {
  type HcClient,
  HcRpcError,
  type HcTransport,
} from "../src/herdr/client.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import type { MachineView } from "../src/herdr/types.ts";
import { runSectorCommand } from "../src/sector.ts";
import {
  runCaptured,
  type SshCall,
  type SshResult,
} from "../src/sector-add.ts";
import { TimeLimitError, withTimeLimit } from "../src/time-limit.ts";

const tmp = mkdtempSync(join(tmpdir(), "fc-b42-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const rog = { id: "ROG", name: "rog" };

function pcAsTheMacSeesIt(addresses?: string[]): RosterMember {
  return {
    id: "PC",
    name: "prince-desktop",
    removed: false,
    changed_ms: 0,
    changed_by: "macstudio",
    reach: { MAC: { target: "princ@PRINCE-Desktop.local", at_ms: 5 } },
    ...(addresses === undefined
      ? {}
      : { addresses: { list: addresses, at_ms: 7 } }),
  };
}

describe("B42: every address a member is known by", () => {
  test("withHost swaps only the host, keeping ssh://, the user and the port", () => {
    expect(withHost("princ@PRINCE-Desktop.local", "10.0.0.12")).toBe(
      "princ@10.0.0.12",
    );
    expect(withHost("ssh://fleet@box.local:2221", "10.0.0.5")).toBe(
      "ssh://fleet@10.0.0.5:2221",
    );
    expect(withHost("me@[fe80::1]:22", "10.0.0.5")).toBe("me@10.0.0.5:22");
    // A Host alias carries no user: there is nothing to build a guess from.
    expect(withHost("macstudio", "10.0.0.214")).toBeUndefined();
  });

  test("the address others use comes first, then the member's own addresses, this machine's network first", () => {
    const pc = pcAsTheMacSeesIt(["172.20.16.1", "10.0.0.12"]);
    expect(candidateTargets(pc, rog.id, ["10.0.0.177"])).toEqual([
      "princ@PRINCE-Desktop.local",
      "princ@10.0.0.12",
      "princ@172.20.16.1",
    ]);
    // With no addresses recorded it is the old single guess.
    expect(candidateTargets(pcAsTheMacSeesIt(), rog.id)).toEqual([
      "princ@PRINCE-Desktop.local",
    ]);
    // Loopback addresses are never guessed, and the guesses are capped.
    const many = pcAsTheMacSeesIt([
      "127.0.0.1",
      "10.0.1.1",
      "10.0.2.1",
      "10.0.3.1",
      "10.0.4.1",
      "10.0.5.1",
    ]);
    const c = candidateTargets(many, rog.id);
    expect(c).not.toContain("princ@127.0.0.1");
    expect(c).toHaveLength(5);
  });

  test("a machine records its own addresses once; the newer list wins a merge; the list survives a round trip", () => {
    const self = { id: "PC", name: "prince-desktop" };
    const a = noteAddresses(emptyRoster(), self, ["10.0.0.12"], 100);
    expect(a.members[0]?.addresses).toEqual({
      list: ["10.0.0.12"],
      at_ms: 100,
    });
    // The same list again changes nothing, so a sync settles.
    expect(noteAddresses(a, self, ["10.0.0.12"], 200)).toEqual(a);
    const b = noteAddresses(a, self, ["10.0.0.13"], 300);
    expect(mergeRosters(a, b).members[0]?.addresses?.list).toEqual([
      "10.0.0.13",
    ]);
    expect(mergeRosters(b, a).members[0]?.addresses?.list).toEqual([
      "10.0.0.13",
    ]);
    expect(parseRoster(JSON.parse(JSON.stringify(b)))).toEqual(b);
    // A list from a build without addresses still reads.
    expect(
      parseRoster({ members: [{ id: "X", name: "x", reach: {} }] }).members[0]
        ?.addresses,
    ).toBeUndefined();
  });
});

/** A fake core whose machine.add answers per target: "ok", "never" (no answer), or an error kind. */
function fakeCore(answers: Record<string, string>) {
  const machines: MachineView[] = [];
  const added: string[] = [];
  const client = {
    methodNames: () => [],
    hello: async () => ({ generation: 1 }),
    call: async (method: string, p: Record<string, unknown>) => {
      if (method === "machine.list") return { machines: [...machines] };
      if (method === "machine.add") {
        const target = p.target as string;
        added.push(target);
        const a = answers[target] ?? "unreachable";
        if (a === "never") return new Promise(() => {});
        if (a !== "ok")
          throw new HcRpcError({
            code: -32000,
            message: `cannot reach ${target}: Host key verification failed.`,
            data: { kind: a },
          });
        const m: MachineView = {
          id: "PC",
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

describe("B42: sync adds by the first address that works here", () => {
  const incoming = {
    schema_version: 1 as const,
    members: [pcAsTheMacSeesIt(["10.0.0.12"])],
  };

  test("the .local name fails, the member's own address works and is what this machine records", async () => {
    const home = join(tmp, "first-that-works");
    const f = fakeCore({ "princ@10.0.0.12": "ok" });
    const r = await applyRoster(f.client, rog, {
      fleetHome: home,
      incoming,
      addresses: () => ["10.0.0.177"],
      checkHostKey: async () => "unknown",
    });
    expect(f.added).toEqual(["princ@PRINCE-Desktop.local", "princ@10.0.0.12"]);
    expect(r.done).toEqual(["added prince-desktop (princ@10.0.0.12)"]);
    expect(r.failed).toEqual([]);
    const pc = r.roster.members.find((m) => m.id === "PC");
    expect(pc?.reach.ROG?.target).toBe("princ@10.0.0.12");
    // This machine's own addresses are in the list for the others.
    expect(
      r.roster.members.find((m) => m.id === "ROG")?.addresses?.list,
    ).toEqual(["10.0.0.177"]);
  });

  test("an add that never answers is given up on and the next address tried", async () => {
    const f = fakeCore({
      "princ@PRINCE-Desktop.local": "never",
      "princ@10.0.0.12": "ok",
    });
    const r = await applyRoster(f.client, rog, {
      fleetHome: join(tmp, "never-answers"),
      incoming,
      addresses: () => [],
      addTimeoutMs: 50,
      checkHostKey: async () => "unknown",
    });
    expect(r.done).toEqual(["added prince-desktop (princ@10.0.0.12)"]);
  });

  test("when no address works the failure names each one and why", async () => {
    const f = fakeCore({ "princ@PRINCE-Desktop.local": "never" });
    const r = await applyRoster(f.client, rog, {
      fleetHome: join(tmp, "none-works"),
      incoming,
      addresses: () => [],
      addTimeoutMs: 50,
      checkHostKey: async () => "unknown",
    });
    expect(r.done).toEqual([]);
    expect(r.failed).toHaveLength(1);
    const line = r.failed[0] as string;
    expect(line).toContain("could not add prince-desktop");
    expect(line).toContain(
      "princ@PRINCE-Desktop.local: herdr-core adding prince-desktop at princ@PRINCE-Desktop.local did not answer within 50 ms",
    );
    expect(line).toContain("princ@10.0.0.12: ");
    expect(line).toContain("Host key verification failed");
  });

  test("a member already in this core under the address that works is left alone", () => {
    const r = observeCore(
      { schema_version: 1, members: [pcAsTheMacSeesIt(["10.0.0.12"])] },
      rog,
      [
        {
          id: "PC",
          name: "prince-desktop",
          host: "x",
          target: "princ@10.0.0.12",
          state: "connected",
          version: "1",
        },
      ],
      9,
    );
    expect(r.members.find((m) => m.id === "PC")?.reach.ROG?.target).toBe(
      "princ@10.0.0.12",
    );
  });
});

describe("B42: nothing waits for ever", () => {
  test("withTimeLimit says what did not answer", async () => {
    const e = await withTimeLimit(new Promise(() => {}), 20, "the core").catch(
      (x) => x,
    );
    expect(e).toBeInstanceOf(TimeLimitError);
    expect((e as Error).message).toBe("the core did not answer within 20 ms");
    expect(await withTimeLimit(Promise.resolve(3), 1000, "x")).toBe(3);
  });

  test("runCaptured reads output written to files and the exit code", async () => {
    const r = await runCaptured(
      process.execPath,
      [
        "-e",
        "process.stdout.write('Darwin\\n'); process.stderr.write('note\\n'); process.exit(3)",
      ],
      { timeoutMs: 30_000 },
    );
    expect(r).toEqual({ code: 3, stdout: "Darwin\n", stderr: "note\n" });
  });

  test("runCaptured passes standard input on", async () => {
    const r = await runCaptured(
      process.execPath,
      ["-e", "process.stdout.write(require('fs').readFileSync(0, 'utf8'))"],
      { input: "hello", timeoutMs: 30_000 },
    );
    expect(r.stdout).toBe("hello");
  });

  test("a program that never ends is stopped at its time limit, with what it printed", async () => {
    const started = Date.now();
    const r = await runCaptured(
      process.execPath,
      [
        "-e",
        "process.stderr.write('Permission denied (publickey).\\n'); setInterval(() => {}, 1000)",
      ],
      { timeoutMs: 1500 },
    );
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(r.timedOut).toBe(true);
    expect(r.code).toBe(124);
    expect(r.stderr).toContain("Permission denied (publickey).");
    expect(r.stderr).toContain("stopped after 2 s with no end");
  });

  test("sector add says an ssh that did not end timed out, and installs and joins nothing", async () => {
    const calls: SshCall[] = [];
    const ssh = async (c: SshCall): Promise<SshResult> => {
      calls.push(c);
      return {
        code: 124,
        stdout: "",
        stderr: "\nstopped after 90 s with no end",
        timedOut: true,
      };
    };
    const coreCalls: string[] = [];
    const transport: HcTransport = {
      request: async (method) => {
        coreCalls.push(method);
        return { generation: 1 };
      },
    };
    const session: HcSession = {
      request: (m, p) => transport.request(m, p ?? {}),
      close: () => {},
    };
    const out: string[] = [];
    const err: string[] = [];
    const code = await runSectorCommand(["add", "princ@10.0.0.12"], {
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      connect: async () => session,
      ssh,
    });
    expect(code).toBe(1);
    expect(calls).toHaveLength(1);
    expect(coreCalls).toEqual([]);
    const e = err.join("\n");
    expect(e).toContain("fleetctl sector add: timed_out:");
    expect(e).toContain("ssh to princ@10.0.0.12 (uname -s) did not finish");
    expect(e).toContain("stopped after 90 s");
  });
});
