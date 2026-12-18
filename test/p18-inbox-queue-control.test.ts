// Cancel, move and send-now for queued messages (task P18.SS1.SH1.T2): `fleetctl inbox cancel|move|now`.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commission } from "../src/commission.ts";
import {
  cancelInbox,
  inboxPass,
  inboxView,
  listInbox,
  newInboxTracker,
  nowInbox,
  runInboxCommand,
  sendInbox,
} from "../src/inbox.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";

setDefaultTimeout(60_000);

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-p18-queue-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

let n = 0;
function sampleRepo(): string {
  const dir = join(base, `repo${n++}`);
  mkdirSync(dir);
  const r = spawnSync("git", ["init", "-q"], { cwd: dir, encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
  commission(dir, { fleetHome: join(base, "fleet-home") });
  return dir;
}

const term = (state: "idle" | "working") =>
  ({ address: "t1", state: "running", status: { state }, labels: {} }) as never;

const kinds = (root: string) =>
  readLedger(ledgerPath(root)).records.map((r) => r.kind);

async function cli(repo: string, ...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runInboxCommand([...args, "--root", repo], {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    core: async () => {
      throw new Error("no core in this test");
    },
  });
  return { code, out, err };
}

describe("inbox cancel", () => {
  test("cancels an accepted message, records it, and it is never delivered", async () => {
    const repo = sampleRepo();
    await sendInbox(repo, "7", "one");
    await sendInbox(repo, "7", "two");
    const r = await cli(repo, "cancel", "7", "1");
    expect(r.code).toBe(0);
    expect(r.out).toEqual(["cancelled 0001"]);
    expect(kinds(repo)).toContain("inbox.cancelled");
    const v = inboxView(repo, "7");
    expect(v.find((m) => m.num === 1)?.state).toBe("cancelled");
    expect(v.find((m) => m.num === 1)?.cancelledAt).not.toBeNull();
    expect(listInbox(repo, "7").map((m) => m.num)).toEqual([2]);
    const typed: string[] = [];
    const p = await inboxPass(
      repo,
      "7",
      term("idle"),
      async (_a, t) => {
        typed.push(t);
      },
      newInboxTracker(),
    );
    expect(p.delivered).toEqual([2]);
    expect(typed.join("\n")).not.toContain("one");
  });

  test("refuses a delivered, cancelled or unknown message", async () => {
    const repo = sampleRepo();
    await sendInbox(repo, "7", "one");
    await inboxPass(repo, "7", term("idle"), async () => {}, newInboxTracker());
    const d = await cli(repo, "cancel", "7", "1");
    expect(d.code).toBe(1);
    expect(d.err[0]).toContain("already delivered");
    await sendInbox(repo, "7", "two");
    expect((await cli(repo, "cancel", "7", "2")).code).toBe(0);
    expect((await cli(repo, "cancel", "7", "2")).err[0]).toContain("cancelled");
    expect((await cli(repo, "cancel", "7", "9")).err[0]).toContain(
      "no message 0009",
    );
    await expect(cancelInbox(repo, "7", 1)).rejects.toThrow();
  });
});

describe("inbox move", () => {
  test("changes delivery order without changing numbers", async () => {
    const repo = sampleRepo();
    for (const l of ["a", "b", "c"]) await sendInbox(repo, "7", l);
    const r = await cli(repo, "move", "7", "3", "first");
    expect(r.code).toBe(0);
    expect(r.out[0]).toBe("moved 0003 to place 1; order: 0003 0001 0002");
    expect(listInbox(repo, "7").map((m) => m.line)).toEqual(["c", "a", "b"]);
    expect((await cli(repo, "move", "7", "3", "2")).out[0]).toContain(
      "order: 0001 0003 0002",
    );
    expect((await cli(repo, "move", "7", "1", "last")).out[0]).toContain(
      "order: 0003 0002 0001",
    );
    expect(kinds(repo).filter((k) => k === "inbox.moved")).toHaveLength(3);
    // delivery follows the new order
    const typed: string[] = [];
    await inboxPass(
      repo,
      "7",
      term("idle"),
      async (_a, t) => {
        typed.push(t);
      },
      newInboxTracker(),
    );
    expect(typed[0]).toContain("Message 0003");
  });

  test("a delivered message cannot be moved and a bad place is refused", async () => {
    const repo = sampleRepo();
    await sendInbox(repo, "7", "a");
    await sendInbox(repo, "7", "b");
    await inboxPass(repo, "7", term("idle"), async () => {}, newInboxTracker());
    expect((await cli(repo, "move", "7", "1", "last")).code).toBe(1);
    expect((await cli(repo, "move", "7", "2", "zero")).err[0]).toContain(
      "invalid place",
    );
  });
});

describe("inbox now", () => {
  const fake = (idle: boolean, outcome = "stopped") => {
    const log: string[] = [];
    return {
      log,
      t: {
        address: "t1",
        idle,
        interrupt: async () => {
          log.push("interrupt");
          return { outcome };
        },
        send: async (text: string) => {
          log.push(`send:${text}`);
        },
      },
    };
  };

  test("interrupts a busy Commander and delivers at once, ahead of the queue", async () => {
    const repo = sampleRepo();
    await sendInbox(repo, "7", "first in line");
    await sendInbox(repo, "7", "urgent");
    const f = fake(false);
    const r = await nowInbox(repo, "7", 2, f.t);
    expect(r.interrupted).toBe(true);
    expect(f.log[0]).toBe("interrupt");
    expect(f.log[1]).toContain("urgent");
    const v = inboxView(repo, "7");
    expect(v.find((m) => m.num === 2)?.state).toBe("delivered");
    expect(v.find((m) => m.num === 1)?.state).toBe("accepted");
    const rec = readLedger(ledgerPath(repo)).records.find(
      (x) => x.kind === "inbox.delivered",
    );
    expect(rec?.data?.now).toBe(true);
  });

  test("an idle Commander is not interrupted", async () => {
    const repo = sampleRepo();
    await sendInbox(repo, "7", "go");
    const f = fake(true);
    const r = await nowInbox(repo, "7", 1, f.t);
    expect(r.interrupted).toBe(false);
    expect(f.log).toHaveLength(1);
  });

  test("a Commander that does not stop leaves the message first and typed nowhere", async () => {
    const repo = sampleRepo();
    await sendInbox(repo, "7", "a");
    await sendInbox(repo, "7", "b");
    const f = fake(false, "still_working");
    await expect(nowInbox(repo, "7", 2, f.t)).rejects.toThrow("did not stop");
    expect(f.log).toEqual(["interrupt"]);
    expect(listInbox(repo, "7").map((m) => m.num)).toEqual([2, 1]);
    expect(inboxView(repo, "7").find((m) => m.num === 2)?.state).toBe(
      "accepted",
    );
  });

  test("the command with no reachable agent says so and leaves the message accepted", async () => {
    const repo = sampleRepo();
    await sendInbox(repo, "7", "a");
    const r = await cli(repo, "now", "7", "1");
    expect(r.code).toBe(1);
    expect(r.err[0]).toContain("the message stays accepted");
    expect(inboxView(repo, "7")[0]?.state).toBe("accepted");
  });
});
