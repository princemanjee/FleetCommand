// Task P38.SS2.SH1.T2: a trial must never reach the real fleet. Found 2 Jan 2027: a hand trial of P38.SS2.SH1.T1
// set FLEETCTL_HOME (a name nothing reads) instead of FLEET_HOME, so its scratch project ran on the real fleet home,
// and `mission add` and `mission list` asked the real plan home for a plan. A project in the temporary folder now
// stays on this machine, whichever fleet home it runs on.
// bun test test/throwaway-home-stays-alone.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultFleetSettings } from "../src/fleet-home.ts";
import { PROTOCOL_GENERATION } from "../src/herdr/types.ts";
import { homePullMarkPath } from "../src/plan-home.ts";
import { isTestFleet } from "../src/secret-store.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-alone-")));
// A fleet home that counts as a real one must lie outside the temporary folder; this is the checkout's place for
// tests that need that.
const scratch = join(
  import.meta.dir,
  "..",
  ".fleet",
  "test-scratch",
  `alone-${process.pid}`,
);

/** Every method the stand-in core was asked, by any fleetctl the tests start. */
const asked: string[] = [];
const socketPath =
  process.platform === "win32"
    ? `\\\\.\\pipe\\fleetctl-alone-${process.pid}`
    : join(base, "core.sock");
const core = net.createServer((socket) => {
  let buffer = "";
  socket.on("error", () => {});
  socket.on("data", (chunk) => {
    buffer += chunk.toString("utf8");
    let at = buffer.indexOf("\n");
    while (at >= 0) {
      const line = buffer.slice(0, at).trim();
      buffer = buffer.slice(at + 1);
      at = buffer.indexOf("\n");
      if (line === "") continue;
      const req = JSON.parse(line) as { id: number; method: string };
      asked.push(req.method);
      const result =
        req.method === "machine.list"
          ? {
              machines: [
                {
                  name: "other-machine",
                  target: "ssh://fleet@other-machine",
                  state: "connected",
                },
              ],
            }
          : { protocol_generation: PROTOCOL_GENERATION };
      socket.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: req.id, result })}\n`,
      );
    }
  });
});
await new Promise<void>((resolve) => core.listen(socketPath, () => resolve()));
afterAll(() => {
  core.close();
  rmSync(base, { recursive: true, force: true });
  rmSync(scratch, { recursive: true, force: true });
});

/** `fleetctl <args>` as a shell starts it: nothing of the test preload's that turns the plan home off. */
function fleetctl(
  fleetHome: string,
  args: string[],
): Promise<{ code: number | null; text: string }> {
  const env: Record<string, string | undefined> = {
    ...process.env,
    FLEET_HOME: fleetHome,
    HC_SOCKET: socketPath,
  };
  delete env.FLEETCTL_NO_SHARED_PLAN;
  delete env.FLEETCTL_NO_HOME_SYNC;
  delete env.FLEETCTL_NO_HOME_PULL;
  delete env.HC_TERMINAL_ID;
  delete env.HC_SCOPE;
  delete env.FLEET_COMMANDER_TASK;
  return new Promise((resolve, reject) => {
    const kid = spawn(
      process.execPath,
      [join(import.meta.dir, "..", "src", "cli.ts"), ...args],
      { cwd: base, env },
    );
    let text = "";
    kid.stdout.on("data", (d) => {
      text += d;
    });
    kid.stderr.on("data", (d) => {
      text += d;
    });
    kid.on("error", reject);
    kid.on("close", (code) => resolve({ code, text }));
  });
}

async function scratchProject(
  fleetHome: string,
  name: string,
): Promise<string> {
  const root = join(base, name);
  mkdirSync(root, { recursive: true });
  spawnSync("git", ["init", "-q", "-b", "main", root]);
  const r = await fleetctl(fleetHome, ["commission", root]);
  expect(r.code, r.text).toBe(0);
  return root;
}

/** task add, task set and plan sync on `root`; what they said, and what they asked of the core. */
async function trial(fleetHome: string, root: string) {
  asked.length = 0;
  const add = await fleetctl(fleetHome, [
    "task",
    "add",
    "--title",
    "One",
    "--root",
    root,
  ]);
  expect(add.code, add.text).toBe(0);
  const id = /added (\S+)/.exec(add.text)?.[1] as string;
  const set = await fleetctl(fleetHome, [
    "task",
    "set",
    id,
    "--title",
    "Two",
    "--root",
    root,
  ]);
  expect(set.code, set.text).toBe(0);
  // Written before a pull or a push to the plan home is started (read now: `plan sync` writes the second too).
  const pulled = existsSync(homePullMarkPath(root));
  const pushed = existsSync(join(root, ".fleet", "home-sync-pending"));
  const sync = await fleetctl(fleetHome, [
    "plan",
    "sync",
    "--home",
    "--root",
    root,
  ]);
  return {
    said: add.text + set.text,
    sync,
    machinesAsked: asked.filter((m) => m.startsWith("machine.")),
    pulled,
    pushed,
  };
}

describe("a trial stays on its own machine", () => {
  test("a new empty fleet home names no plan home and is its own", async () => {
    const empty = join(base, "empty-home");
    mkdirSync(empty);
    const root = await scratchProject(empty, "on-empty-home");
    const t = await trial(empty, root);
    expect(t.sync.text).toContain("no plan home set");
    expect(t.said).not.toContain("other-machine");
    expect(t.machinesAsked).toEqual([]);
    expect([t.pulled, t.pushed]).toEqual([false, false]);
  });

  test("a scratch project on a fleet home that names a plan home asks no other machine", async () => {
    const real = join(scratch, "home");
    mkdirSync(real, { recursive: true });
    // The premise: this home is not taken for a throwaway one, as the owner's is not.
    expect(isTestFleet(real, {})).toBe(false);
    writeFileSync(
      join(real, "settings.json"),
      JSON.stringify({
        ...defaultFleetSettings(),
        plan_home_sector: "other-machine",
      }),
    );
    const root = await scratchProject(real, "on-real-home");
    const t = await trial(real, root);
    expect(t.said).not.toContain("could not reach the plan home");
    expect(t.sync.text).toContain("temporary folder");
    expect(t.sync.code).toBe(1);
    expect(t.machinesAsked).toEqual([]);
    expect([t.pulled, t.pushed]).toEqual([false, false]);
  });
});
