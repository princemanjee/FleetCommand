// Task P30.SS2.SH5.T2 (W2): a report on another machine reaches a First Mate that works at its next step, once. Two
// made-up machines, each a fleet home and a copy of the project with its own ledger and wake queue: the First Mate works
// on "pc", a Task on "mac" reports. The hooks are those `fleetctl hq` writes in the First Mate's folder, run as real
// processes with the input Claude Code gives them. No herdr-core and no network.
// The same command on macOS, Windows and Linux: bun test test/wake-other-machine.test.ts
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CLASS_LABEL } from "../src/adapters.ts";
import { commission } from "../src/commission.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { installFirstMateHook, WAKE_HOOK_COMMAND } from "../src/hq.ts";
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
import { answerWakeHand, createWakeGate, toldFile } from "../src/wake-told.ts";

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
  const report = (state: string, line: string, key?: string, at = mac) => {
    const r = makeRecord({
      kind: "ship.report",
      actor: "cmd-P1.SS1.SH1.T1",
      data: { state, line, ...(key === undefined ? {} : { key }) },
    });
    appendFileSync(ledgerPath(at.root), `${JSON.stringify(r)}\n`);
    const w = wakeFromRecord("dock", r);
    if (w !== undefined) enqueueWake(wakeQueuePaths(at.home), w);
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
            env: {
              ...process.env,
              FLEET_HOME: pc.home,
              CLAUDE_PROJECT_DIR: mate,
            },
            encoding: "utf8",
            input: JSON.stringify({ hook_event_name: event, ...more }),
          },
        );
        expect(r.status).toBe(0);
        return r.stdout.trim();
      })
      .join("");
  };
  return { pc, mac, mate, report, pass, fire };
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

test("a step of a subagent never takes it; a failed step is a step too", async () => {
  const f = fleet();
  f.report("blocked", "needs a login", "login");
  await f.pass();
  expect(f.fire("PostToolUse", { agent_id: "a1" })).toBe("");
  expect(f.fire("PostToolUseFailure")).toContain("needs a login");
});

test("resolved on the PC before the step: no word of it", async () => {
  const f = fleet();
  f.report("blocked", "needs a login", "login", f.pc);
  f.report("resolved", "here it is", "login", f.pc);
  expect(f.fire("PostToolUse")).toBe("");
  expect(pendingCount(wakeQueuePaths(f.pc.home))).toBe(0);
});

test("steps that end together tell it once", async () => {
  const f = fleet();
  f.report("blocked", "needs a login", "login");
  await f.pass();
  const outs = await Promise.all(
    [1, 2, 3, 4].map(
      () =>
        new Promise<string>((done) => {
          const c = spawn(
            process.execPath,
            [join(import.meta.dir, "..", "src", "cli.ts"), "wake", "hook"],
            { env: { ...process.env, FLEET_HOME: f.pc.home } },
          );
          let text = "";
          c.stdout.on("data", (d) => {
            text += d;
          });
          c.on("close", () => done(text));
          c.stdin.end(JSON.stringify({ hook_event_name: "PostToolUse" }));
        }),
    ),
  );
  expect(outs.join("").split("needs a login")).toHaveLength(2);
  expect(f.fire("Stop")).toBe("");
});

test("more than one step can hold is left whole for the end of the turn", async () => {
  const f = fleet();
  for (let i = 0; i < 4; i++)
    f.report("blocked", `${i} ${"x".repeat(3000)}`, `k${i}`);
  await f.pass();
  expect(f.fire("PostToolUse")).toBe("");
  expect(f.fire("Stop")).toContain("4 items need you");
});

test("a finding only another machine can settle waits for the end of the turn; a step asks no other machine", async () => {
  const f = fleet();
  const finding = {
    id: "f1",
    ts: new Date().toISOString(),
    spacedock: "dock",
    state: "needs-decision",
    line: "a dependency is no longer done",
    reason: "terminal-verb",
    kind: "vice.finding",
    key: "k",
  };
  const file = toldFile(f.pc.home);
  mkdirSync(join(file, ".."), { recursive: true });
  const thing = JSON.stringify(["dock", "vice.finding", "needs-decision k"]);
  const told = [[thing, { by: "mac", counts: { mac: 0 } }]];
  writeFileSync(file, JSON.stringify({ v: 2, told }));
  const wakes = wakeQueuePaths(f.pc.home);
  enqueueWake(wakes, finding);
  expect(f.fire("PostToolUse")).toBe("");
  expect(pendingCount(wakes)).toBe(1);
  // Nothing stays reserved, so the Stop hook need not wait for it.
  expect(JSON.parse(readFileSync(file, "utf8")).told).toEqual(told);
});

test("a First Mate's folder from before gets the hooks at its next stop and keeps the owner's settings", () => {
  const f = fleet();
  const file = join(f.mate, ".claude", "settings.json");
  const own = { hooks: [{ type: "command", command: "own-tool" }] };
  const stop = { hooks: [{ type: "command", command: WAKE_HOOK_COMMAND }] };
  writeFileSync(
    file,
    JSON.stringify({
      theme: "dark",
      permissions: { allow: ["Bash(ls:*)"] },
      hooks: { Stop: [stop], PreToolUse: [own] },
    }),
  );
  f.fire("Stop");
  const s = JSON.parse(readFileSync(file, "utf8"));
  expect(s.theme).toBe("dark");
  expect(s.permissions).toEqual({ allow: ["Bash(ls:*)"] });
  expect(s.hooks.PreToolUse).toEqual([own]);
  expect(s.hooks.Stop).toEqual([stop]);
  expect(s.hooks.PostToolUse).toEqual([stop]);
  expect(s.hooks.PostToolUseFailure).toEqual([stop]);
  const once = readFileSync(file, "utf8");
  f.fire("Stop");
  expect(readFileSync(file, "utf8")).toBe(once);
});

test("settings that cannot be read, or without our Stop hook, are left as they are", () => {
  const f = fleet();
  const file = join(f.mate, ".claude", "settings.json");
  for (const text of ['{ "theme": "dark", ', '{"theme":"dark"}']) {
    writeFileSync(file, text);
    const r = spawnSync(
      process.execPath,
      [join(import.meta.dir, "..", "src", "cli.ts"), "wake", "hook"],
      {
        env: {
          ...process.env,
          FLEET_HOME: f.pc.home,
          CLAUDE_PROJECT_DIR: f.mate,
        },
        input: JSON.stringify({ hook_event_name: "Stop" }),
      },
    );
    expect(r.status).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(text);
  }
});
