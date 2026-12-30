// Task P30.SS2.SH5.T13: a report to the Orchestrator reaches its terminal (found by its role), and a line that stays
// waiting says why in the watcher's log. Made-up fleet, scripted core.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import {
  spacedockMirrorDir,
  writeSpacedockRegistry,
} from "../src/fleet-home.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { say } from "../src/mailbox.ts";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  ASK_FRESH_MS,
  createSupervisorRuntime,
  scanChatNudges,
} from "../src/supervisor.ts";
import { listPending, wakeQueuePaths } from "../src/wake-queue.ts";

const p = { platform: process.platform as Platform };
const base = realpathSync(mkdtempSync(joinPath(p, tmpdir(), "fc-t13-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

function terminal(address: string, state: string, over: object = {}): Terminal {
  return {
    address,
    name: "orchestrator",
    labels: { "fleet.role": "orchestrator", "herdr.space": "fleet-hq" },
    state: "live",
    status: { state },
    ...over,
  } as unknown as Terminal;
}

let seq = 0;
async function fleet(terminals: Terminal[], fails = false) {
  const home = joinPath(p, base, `home-${seq}`);
  const repo = joinPath(p, base, `dock-${seq++}`);
  mkdirSync(joinPath(p, repo, ".fleet"), { recursive: true });
  writeSpacedockRegistry(home, [{ name: "made-up", path: repo }] as never);
  const sent: string[] = [];
  const logged: string[] = [];
  const client = {
    call: (async (method: string, params: { terminal: string }) => {
      if (method === "terminal.list") return { terminals, machines: [] };
      // What a real idle agent shows: its empty prompt.
      if (method === "terminal.read")
        return { text: "──────────────────────\n❯ \n──────────────────────" };
      if (method === "terminal.send") {
        if (fails) throw new Error("send refused");
        sent.push(params.terminal);
      }
      return {};
    }) as never,
  };
  const rt = createSupervisorRuntime(0);
  const now = Date.now();
  const scan = (after: number) =>
    scanChatNudges(client, rt, {
      fleetHome: home,
      now: now + after,
      log: (l) => logged.push(l),
    });
  await scan(0); // the first look: what is there already is history
  await say(repo, "first-mate", "orchestrator", "the build landed", {
    mirrorDir: spacedockMirrorDir(repo, { fleetHome: home }),
  });
  return { home, sent, logged, scan };
}

describe("a report to the Orchestrator", () => {
  for (const state of ["done", "idle", "working"])
    test(`is typed in its terminal when it is ${state}`, async () => {
      const f = await fleet([terminal("orch", state)]);
      await f.scan(1);
      expect(f.sent).toEqual(["orch"]);
      expect(f.logged).toEqual([]);
    });

  test("is not typed on another machine or into an ended one; the log says so once, the First Mate is woken once", async () => {
    const f = await fleet([
      terminal("mac/orch", "idle"),
      terminal("old", "idle", { state: "finished" }),
    ]);
    await f.scan(1);
    await f.scan(2);
    expect(f.sent).toEqual([]);
    expect(f.logged).toEqual([
      "chat nudges: the line for orchestrator in made-up waits: no terminal was found for it",
    ]);
    expect(listPending(wakeQueuePaths(f.home))).toEqual([]);
    await f.scan(ASK_FRESH_MS + 3);
    await f.scan(ASK_FRESH_MS + 4);
    expect(listPending(wakeQueuePaths(f.home))).toHaveLength(1);
  });

  test("says why in the log when typing fails at a finished turn", async () => {
    const f = await fleet([terminal("orch", "done")], true);
    await f.scan(1);
    await f.scan(60_000);
    expect(f.logged).toEqual([
      "chat nudges: the line for orchestrator in made-up waits: typing into its terminal failed: send refused",
    ]);
  });
});
