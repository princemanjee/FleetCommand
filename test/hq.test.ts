// Plan task 56: fleetctl hq. The first run opens one terminal labelled as the First Mate and
// a second run attaches to it instead of opening another. The terminal carries the herdr.space
// and herdr.tab labels the Herdr window places it by and is kept by the core, and a First Mate
// that runs without them gets them added in place. Everything that changes state runs
// in a private core the test starts and stops; the Herdr window is a recording stand-in, so
// no real window or terminal is touched. Skips where there is no `hc`.
// The same command in PowerShell and zsh: bun test --timeout 120000 test/hq.test.ts
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/cli.ts";
import type { WindowRequest } from "../src/dispatch.ts";
import { createHcClient } from "../src/herdr/client.ts";
import { HcCoreNotRunningError } from "../src/herdr/transport.ts";
import {
  FIRST_MATE_SPACE,
  FIRST_MATE_TAB,
  findFirstMate,
  firstMateLabels,
  HQ_USAGE,
  installFirstMateHook,
  ownerOrdersSection,
  placeFirstMate,
  prepareFirstMateFolder,
  readOwnerOrders,
  runHqCommand,
  WAKE_HOOK_COMMAND,
} from "../src/hq.ts";
import { SUPERVISOR_CONTRACT } from "../src/supervisor-contract.generated.ts";
import { startWatcherBackground } from "../src/watch-cli.ts";
import { runningWatcher, stopWatcher, watcherPaths } from "../src/watcher.ts";
import { findHc, type PrivateCore, startPrivateCore } from "./private-core.ts";
import { type Noted, noteProcess, stillRuns } from "./same-process.ts";
import { forgetBackground, trackBackground } from "./track-processes.ts";

const base = mkdtempSync(join(tmpdir(), "fc-hq-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));

/** A folder path compared without case, slash style or a trailing slash. */
const norm = (d: string): string =>
  realpathSync(d).replace(/\\/g, "/").replace(/\/$/, "").toLowerCase();

describe("fleetctl hq usage and lookup", () => {
  test("an unknown option prints the usage and exits 1", async () => {
    const err: string[] = [];
    expect(
      await main(
        ["hq", "--nope"],
        () => {},
        (l) => err.push(l),
      ),
    ).toBe(1);
    expect(err.join("\n")).toBe(HQ_USAGE);
  });

  // The contract is built into the program, so every installed copy carries it wherever it
  // is placed, with nothing to find beside it.
  test("the built-in supervisor contract is docs/supervisor-contract.md", () => {
    expect(SUPERVISOR_CONTRACT).toBe(
      readFileSync(
        join(import.meta.dir, "..", "docs", "supervisor-contract.md"),
        "utf8",
      ),
    );
  });

  test("with no contract file given, the First Mate's folder gets the built-in contract", () => {
    const dir = join(base, "mate-built-in");
    expect(prepareFirstMateFolder(dir)).toBeUndefined();
    const text = readFileSync(join(dir, "AGENTS.md"), "utf8");
    expect(text).toContain("**Never write to a project.**");
    expect(text).toContain("**Report outcomes faithfully.**");
  });

  test("the copied contract says where it comes from", () => {
    const dir = join(base, "mate-header");
    const contract = join(base, "header-contract.md");
    writeFileSync(contract, "# supervisor contract\n");
    expect(prepareFirstMateFolder(dir, contract)).toBeUndefined();
    const text = readFileSync(join(dir, "AGENTS.md"), "utf8");
    expect(text).toContain("Written by `fleetctl hq`");
    expect(text).toContain("docs/supervisor-contract.md");
    expect(text).toContain("# supervisor contract");
  });

  // P8.SS1.SH1.T56: the owner's standing orders come from the charter and end the AGENTS.md.
  test("the owner's standing orders from the charter end the First Mate's AGENTS.md", () => {
    const dir = join(base, "mate-orders");
    const contract = join(base, "orders-contract.md");
    writeFileSync(contract, "# supervisor contract\n");
    const charter = join(base, "orders-ops.toml");
    writeFileSync(
      charter,
      'schema_version = 1\n[owner_orders]\norders = ["Keep going automatically.", "Up to 5 agents per provider."]\n',
    );
    const read = readOwnerOrders(charter);
    expect(read).toEqual({
      orders: ["Keep going automatically.", "Up to 5 agents per provider."],
    });
    expect(
      prepareFirstMateFolder(
        dir,
        contract,
        "orders" in read ? read.orders : [],
      ),
    ).toBeUndefined();
    const text = readFileSync(join(dir, "AGENTS.md"), "utf8");
    const at = text.indexOf("## Owner's standing orders");
    expect(at).toBeGreaterThan(text.indexOf("# supervisor contract"));
    expect(text.slice(at)).toContain("- Keep going automatically.\n");
    expect(text.slice(at)).toContain("- Up to 5 agents per provider.\n");
    // The orders never lift a safety boundary.
    expect(text.slice(at)).toContain(
      "destructive, irreversible or security-sensitive, spends money or needs a credential",
    );
  });

  test("no orders, or no charter, adds no section", () => {
    expect(ownerOrdersSection([])).toBe("");
    expect(readOwnerOrders(join(base, "no-such-ops.toml"))).toEqual({
      orders: [],
    });
    const dir = join(base, "mate-no-orders");
    expect(prepareFirstMateFolder(dir)).toBeUndefined();
    expect(readFileSync(join(dir, "AGENTS.md"), "utf8")).not.toContain(
      "## Owner's standing orders",
    );
  });

  test("a charter that fails the check is a problem, so no First Mate starts without the orders", () => {
    const charter = join(base, "bad-orders-ops.toml");
    writeFileSync(
      charter,
      'schema_version = 1\n[owner_orders]\norders = "keep going"\n',
    );
    const read = readOwnerOrders(charter);
    expect("problem" in read && read.problem).toContain(
      "owner_orders.orders: expected an array of strings",
    );
  });

  // The built-in contract has the First Mate decide and act, and keeps the safety boundaries.
  test("the built-in contract decides and acts, asks once, and keeps every safety boundary", () => {
    expect(SUPERVISOR_CONTRACT).not.toContain("ask one short question first");
    expect(SUPERVISOR_CONTRACT).not.toContain("or something outside the Task");
    expect(SUPERVISOR_CONTRACT).toContain("decide and act");
    expect(SUPERVISOR_CONTRACT).toContain("never restate it");
    for (const boundary of [
      "**Never write to a project.**",
      "**Merge only work you have checked and accepted.**",
      "**Never tear down unlanded work.**",
      "Destructive, irreversible, security-sensitive, discard and merge actions still need the Fleet Admiral to name the action.",
    ])
      expect(SUPERVISOR_CONTRACT).toContain(boundary);
  });

  // B24r: the no-core failure carries the kind, like `fleetctl recover` and the others do.
  test("no core running is core_not_running and starts nothing", async () => {
    const err: string[] = [];
    const code = await runHqCommand([], {
      out: () => {},
      err: (l) => err.push(l),
      connect: async () => {
        throw new HcCoreNotRunningError("no herdr-core is running here");
      },
      focus: () => undefined,
      watcher: async () => undefined,
    });
    expect(code).toBe(1);
    expect(err.join("\n")).toMatch(/^fleetctl hq: core_not_running: /);
  });

  test("only a live terminal with the First Mate role counts", () => {
    const t = (labels: Record<string, string>, state: string) =>
      ({ address: "t1", labels, state }) as never;
    expect(findFirstMate([t({ "fleet.role": "commander" }, "running")])).toBe(
      undefined,
    );
    expect(findFirstMate([t({ "fleet.role": "first-mate" }, "finished")])).toBe(
      undefined,
    );
    expect(
      findFirstMate([t({ "fleet.role": "first-mate" }, "running")]),
    ).toBeDefined();
  });

  test("the First Mate's labels place it in the Herdr window", () => {
    expect(firstMateLabels()).toEqual({
      "fleet.role": "first-mate",
      "herdr.space": "fleet-hq",
      "herdr.tab": "first-mate",
    });
  });

  // A scripted core: what `placeFirstMate` asks of it, with no terminal anywhere.
  const scripted = (fail: string[] = [], kept = false) => {
    const calls: { method: string; params: Record<string, unknown> }[] = [];
    const client = {
      // biome-ignore lint/suspicious/noExplicitAny: a test double for the generic client
      call: (async (method: string, params: any) => {
        calls.push({ method, params });
        if (fail.includes(method)) throw new Error(`${method} refused`);
        return {
          address: params.terminal,
          state: "live",
          labels: { "fleet.role": "first-mate", ...params.labels },
          keep: kept || method === "terminal.keep",
        };
      }) as never,
    };
    return { client, calls };
  };
  const mate = (labels: Record<string, string>, keep = false) =>
    ({
      address: "t9",
      state: "live",
      labels: { "fleet.role": "first-mate", ...labels },
      keep,
    }) as never;

  test("a First Mate without the window labels gets both and is kept, with no restart", async () => {
    const core = scripted();
    const r = await placeFirstMate(core.client, mate({}));
    expect(r.placed).toBe(true);
    expect(r.warnings).toEqual([]);
    expect(core.calls).toEqual([
      {
        method: "terminal.label",
        params: {
          terminal: "t9",
          labels: { "herdr.space": "fleet-hq", "herdr.tab": "first-mate" },
        },
      },
      { method: "terminal.keep", params: { terminal: "t9", keep: true } },
    ]);
  });

  test("a placed, kept First Mate is left alone, and a label someone set is not replaced", async () => {
    const placed = scripted();
    const r = await placeFirstMate(
      placed.client,
      mate({ "herdr.space": "elsewhere", "herdr.tab": "mine" }, true),
    );
    expect(r.placed).toBe(false);
    expect(placed.calls).toEqual([]);

    const half = scripted([], true);
    await placeFirstMate(
      half.client,
      mate({ "herdr.space": "elsewhere" }, true),
    );
    expect(half.calls).toEqual([
      {
        method: "terminal.label",
        params: { terminal: "t9", labels: { "herdr.tab": "first-mate" } },
      },
    ]);
  });

  test("a core that refuses the labels or the keep is a warning, not a failure", async () => {
    const core = scripted(["terminal.label", "terminal.keep"]);
    const r = await placeFirstMate(core.client, mate({}));
    expect(r.placed).toBe(false);
    expect(r.warnings).toHaveLength(2);
    expect(r.warnings[0]).toContain("herdr.space and herdr.tab labels");
    expect(r.warnings[1]).toContain("keep");
  });
});

const hc = findHc();

describe.skipIf(hc === undefined)(
  "fleetctl hq in a private core (skipped without hc)",
  () => {
    let core: PrivateCore;
    beforeAll(() => {
      core = startPrivateCore(hc as string);
    });
    afterAll(() => core?.stop());

    test("without the supervisor contract it says so and starts nothing", async () => {
      const err: string[] = [];
      const empty = join(base, "empty");
      mkdirSync(empty);
      const code = await runHqCommand(["--cwd", empty], {
        out: () => {},
        err: (l) => err.push(l),
        connectOptions: { env: core.env, timeoutMs: 60_000 },
        focus: () => undefined,
        watcher: async () => undefined,
        contractFile: join(base, "no-such", "supervisor-contract.md"),
      });
      expect(code).toBe(1);
      expect(err.join("\n")).toContain("supervisor-contract.md");
      expect(existsSync(join(empty, "AGENTS.md"))).toBe(false);
    });

    test("it refuses to start the First Mate inside a repo", async () => {
      const err: string[] = [];
      const repo = join(base, "a-repo");
      mkdirSync(join(repo, ".git"), { recursive: true });
      const inside = join(repo, "sub");
      mkdirSync(inside);
      const contract = join(base, "refuse-contract.md");
      writeFileSync(contract, "# supervisor\n");
      const code = await runHqCommand(["--cwd", inside], {
        out: () => {},
        err: (l) => err.push(l),
        connectOptions: { env: core.env, timeoutMs: 60_000 },
        focus: () => undefined,
        watcher: async () => undefined,
        contractFile: contract,
      });
      expect(code).toBe(1);
      expect(err.join("\n")).toContain("inside a repo");
      expect(existsSync(join(inside, "AGENTS.md"))).toBe(false);
    });

    test("the first run opens one First Mate terminal, the second attaches to it", async () => {
      const fleetHome = join(base, "home");
      mkdirSync(fleetHome, { recursive: true });
      const contract = join(base, "supervisor-contract.md");
      writeFileSync(contract, "# supervisor contract\n");
      const charter = join(base, "first-run-ops.toml");
      writeFileSync(
        charter,
        'schema_version = 1\n[owner_orders]\norders = ["Keep going automatically."]\n',
      );
      // A stand-in harness as the First Mate's program, and the watcher from the real code
      // in the private core's environment, with a throwaway fleet home.
      const fake = join(import.meta.dir, "fixtures", "fake-harness.mjs");
      const savedHome = process.env.FLEET_HOME;
      process.env.FLEET_HOME = fleetHome;
      const focused: string[] = [];
      const named: WindowRequest[] = [];
      let watcher: Noted | undefined;
      const run = async (): Promise<{ code: number; out: string[] }> => {
        const out: string[] = [];
        // No --cwd: the First Mate starts in its own folder, the fleet home.
        const code = await runHqCommand([], {
          out: (l) => out.push(l),
          err: (l) => out.push(`err: ${l}`),
          connectOptions: { env: core.env, timeoutMs: 60_000 },
          focus: (a) => {
            focused.push(a);
            return undefined;
          },
          // A recording stand-in: the real `herdr-app` is never run.
          window: async (req) => {
            named.push(req);
            return [];
          },
          watcher: async () => {
            const r = await startWatcherBackground(fleetHome, {
              ...core.env,
              FLEET_HOME: fleetHome,
            });
            if (r.ok) {
              // B26: the detached watcher must be dead when the test ends.
              trackBackground(r.pid, "the hq watcher");
              watcher = noteProcess(r.pid);
              return undefined;
            }
            return r.problem;
          },
          harness: { program: process.execPath, args: [fake] },
          contractFile: contract,
          charterFile: charter,
        });
        return { code, out };
      };
      const session = await core.connect(60_000);
      const client = createHcClient(session);
      await client.hello();
      try {
        const first = await run();
        expect(first.code).toBe(0);
        expect(first.out[0]).toContain("started the First Mate");
        const labelled = async () =>
          (
            await client.call("terminal.list", {
              labels: { "fleet.role": "first-mate" },
            })
          ).terminals;
        expect(await labelled()).toHaveLength(1);
        const address = (await labelled())[0]?.address as string;
        // The exact launch arguments after the stand-in's own (task P28.SS2.SH1.T1, review
        // message 0004): the machine template's model and effort and its approved list, and
        // nothing that takes a tool, a skill or an MCP server away from the First Mate. An
        // argument added here (--tools, --strict-mcp-config, --disallowedTools) fails this.
        expect((await labelled())[0]?.argv.slice(2)).toEqual([
          "--model",
          "opus",
          "--effort",
          "high",
          "--allowedTools=Read,Grep,Glob,Bash(fleetctl:*)",
        ]);
        // It runs in its own folder under the fleet home, away from the fleet home's own
        // files (secrets.json among them), and that folder holds the supervisor contract as
        // AGENTS.md and a CLAUDE.md that loads it.
        const mateDir = join(fleetHome, "first-mate");
        expect(norm((await labelled())[0]?.cwd ?? "")).toBe(norm(mateDir));
        expect(readFileSync(join(mateDir, "AGENTS.md"), "utf8")).toContain(
          "# supervisor contract",
        );
        expect(readFileSync(join(mateDir, "AGENTS.md"), "utf8")).toContain(
          "- Keep going automatically.\n",
        );
        expect(readFileSync(join(mateDir, "CLAUDE.md"), "utf8")).toBe(
          "@AGENTS.md\n",
        );
        expect(existsSync(join(fleetHome, "AGENTS.md"))).toBe(false);
        expect(runningWatcher(watcherPaths(fleetHome))).toBeDefined();
        // Placed for the Herdr window the way a Commander is: both labels, and kept.
        const placedAs = (await labelled())[0];
        expect(placedAs?.labels).toMatchObject({
          "fleet.role": "first-mate",
          "herdr.space": FIRST_MATE_SPACE,
          "herdr.tab": FIRST_MATE_TAB,
        });
        expect(placedAs?.keep).toBe(true);
        expect(named).toEqual([
          {
            terminal: address,
            space: { id: FIRST_MATE_SPACE, name: "First Mate" },
            tab: { id: FIRST_MATE_TAB, name: "First Mate" },
          },
        ]);

        // A First Mate started before the rule: no window labels, not kept. The next run
        // adds them to the same running terminal.
        await client.call("terminal.label", {
          terminal: address,
          labels: { "herdr.space": "", "herdr.tab": "" },
        });
        await client.call("terminal.keep", { terminal: address, keep: false });
        const bare = (await labelled())[0];
        expect(bare?.labels["herdr.space"]).toBeUndefined();
        expect(bare?.labels["herdr.tab"]).toBeUndefined();
        const relabel = await run();
        expect(relabel.code).toBe(0);
        expect(relabel.out[0]).toContain(
          `attached to the First Mate at ${address} and gave it its place in the Herdr window`,
        );
        const again = (await labelled())[0];
        expect(again?.address).toBe(address);
        expect(again?.created_ms).toBe(bare?.created_ms as number);
        expect(again?.labels).toMatchObject({
          "herdr.space": FIRST_MATE_SPACE,
          "herdr.tab": FIRST_MATE_TAB,
        });
        expect(again?.keep).toBe(true);

        const second = await run();
        expect(second.code).toBe(0);
        expect(second.out[0]).toContain(
          `attached to the First Mate at ${address}`,
        );
        expect(await labelled()).toHaveLength(1);
        expect(focused).toEqual([address, address, address]);
        // Still exactly one watcher.
        expect(runningWatcher(watcherPaths(fleetHome))).toBeDefined();
      } finally {
        await stopWatcher(fleetHome);
        if (watcher !== undefined) {
          // The stop must have ended the process, not just released the lock.
          expect(stillRuns(watcher)).toBe(false);
          forgetBackground(watcher.pid);
        }
        session.close();
        if (savedHome === undefined) delete process.env.FLEET_HOME;
        else process.env.FLEET_HOME = savedHome;
      }
    }, 120_000);
  },
);

describe("the First Mate's Stop hook (T22)", () => {
  const settingsOf = (dir: string) =>
    JSON.parse(readFileSync(join(dir, ".claude", "settings.json"), "utf8"));

  test("preparing the folder installs `fleetctl wake hook` as a Stop hook", () => {
    const dir = join(base, "mate-hook");
    expect(prepareFirstMateFolder(dir)).toBeUndefined();
    const stop = settingsOf(dir).hooks.Stop;
    expect(stop).toHaveLength(1);
    expect(stop[0].hooks[0]).toEqual({
      type: "command",
      command: WAKE_HOOK_COMMAND,
    });
    expect(WAKE_HOOK_COMMAND).toBe("fleetctl wake hook");
  });

  test("a second install keeps one entry and the settings already there", () => {
    const dir = join(base, "mate-hook-merge");
    mkdirSync(join(dir, ".claude"), { recursive: true });
    writeFileSync(
      join(dir, ".claude", "settings.json"),
      JSON.stringify({
        theme: "dark",
        hooks: {
          Stop: [{ hooks: [{ type: "command", command: "other-tool" }] }],
        },
      }),
    );
    installFirstMateHook(dir);
    installFirstMateHook(dir);
    const s = settingsOf(dir);
    expect(s.theme).toBe("dark");
    const cmds = s.hooks.Stop.flatMap((g: { hooks: { command: string }[] }) =>
      g.hooks.map((h) => h.command),
    );
    expect(cmds).toEqual(["other-tool", WAKE_HOOK_COMMAND]);
  });
});
