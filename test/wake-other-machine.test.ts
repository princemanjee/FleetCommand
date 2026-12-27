// Task P30.SS2.SH5.T2 (W2): a report on another machine reaches a First Mate that works at its next step, once. Two
// made-up machines, each a fleet home and a copy of the project with its own ledger and wake queue: the First Mate works
// on "pc", a Task on "mac" reports. The hooks are those `fleetctl hq` writes in the First Mate's folder, run as real
// processes with the input Claude Code gives them. No herdr-core and no network.
// The same command on macOS, Windows and Linux: bun test test/wake-other-machine.test.ts
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CLASS_LABEL } from "../src/adapters.ts";
import { commission } from "../src/commission.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { installFirstMateHook } from "../src/hq.ts";
import { ledgerPath, makeRecord } from "../src/ledger.ts";
import {
  deliverWakes,
  enqueueWake,
  FIRST_MATE_ROLE,
  pendingCount,
  ROLE_LABEL,
  wakeFromRecord,
  wakeQueuePaths,
} from "../src/wake-queue.ts";
import { answerWakeHand, createWakeGate } from "../src/wake-told.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-w2-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
let n = 0;

function machine(fleet: string, name: string) {
  const home = join(base, fleet, name, "home");
  const root = join(base, fleet, name, "dock");
  mkdirSync(root, { recursive: true });
  if (spawnSync("git", ["init", "-q", "-b", "main", root]).status !== 0)
    throw new Error("git init failed");
  commission(root, { fleetHome: home });
  mkdirSync(join(root, ".fleet", "ledger"), { recursive: true });
  return { name, home, root };
}

function fleet() {
  const f = `f${++n}`;
  const pc = machine(f, "pc");
  const mac = machine(f, "mac");
  const mate = join(base, f, "first-mate");
  mkdirSync(mate);
  installFirstMateHook(mate);
  /** A Task's report on the Mac, and the wake the watcher there makes of it. */
  const report = (state: string, line: string, key?: string) => {
    const r = makeRecord({
      kind: "ship.report",
      actor: "cmd-P1.SS1.SH1.T1",
      data: { state, line, ...(key === undefined ? {} : { key }) },
    });
    appendFileSync(ledgerPath(mac.root), `${JSON.stringify(r)}\n`);
    const w = wakeFromRecord("dock", r);
    if (w !== undefined) enqueueWake(wakeQueuePaths(mac.home), w);
  };
  /** One pass of the Mac's watcher, which sees the First Mate at work on the PC. */
  const pass = () =>
    deliverWakes(
      {
        call: (async (method: string) => {
          if (method !== "terminal.list") throw new Error(`no ${method} here`);
          return {
            terminals: [
              {
                address: "pc/t1",
                labels: {
                  [ROLE_LABEL]: FIRST_MATE_ROLE,
                  [CLASS_LABEL]: "claude-code",
                },
                state: "live",
                status: { state: "working" },
              } as unknown as Terminal,
            ],
          };
        }) as never,
      },
      wakeQueuePaths(mac.home),
      {
        gate: createWakeGate(undefined, {
          fleetHome: mac.home,
          machine: mac.name,
          onMachine: async (_to, _args, input) =>
            JSON.stringify(
              answerWakeHand(JSON.parse(input), {
                fleetHome: pc.home,
                machine: pc.name,
              }),
            ),
        }),
      },
    );
  /** What Claude Code gets from the hooks of the First Mate's folder at `event`. */
  const fire = (event: string, more: Record<string, unknown> = {}): string => {
    const doc = JSON.parse(
      readFileSync(join(mate, ".claude", "settings.json"), "utf8"),
    ) as { hooks: Record<string, { hooks: { command: string }[] }[]> };
    return (doc.hooks[event] ?? [])
      .flatMap((g) => g.hooks)
      .map(({ command }) => {
        const [program, ...args] = command.split(" ");
        expect(program).toBe("fleetctl");
        const r = spawnSync(
          process.execPath,
          [join(import.meta.dir, "..", "src", "cli.ts"), ...args],
          {
            env: { ...process.env, FLEET_HOME: pc.home },
            encoding: "utf8",
            input: JSON.stringify({ hook_event_name: event, ...more }),
          },
        );
        expect(r.status).toBe(0);
        return r.stdout.trim();
      })
      .join("");
  };
  return { pc, mac, report, pass, fire };
}

test("blocked on the Mac while the First Mate works on the PC: told after its current step, once", async () => {
  const f = fleet();
  expect(f.fire("PostToolUse")).toBe("");
  f.report("blocked", "needs a login", "login");
  expect(await f.pass()).toEqual({ handed: 1 });
  expect(pendingCount(wakeQueuePaths(f.pc.home))).toBe(1);

  const step = f.fire("PostToolUse");
  expect(step).not.toBe("");
  const said = JSON.parse(step).hookSpecificOutput;
  expect(said.hookEventName).toBe("PostToolUse");
  expect(said.additionalContext).toContain("needs a login");

  expect(f.fire("PostToolUse")).toBe("");
  expect(f.fire("Stop")).toBe("");
  await f.pass();
  expect(f.fire("PostToolUse")).toBe("");
});
