// Inbox receipts and idle-only delivery (task P18.SS1.SH1.T1): every message carries a request id and is
// ledgered as inbox.accepted, inbox.delivered and inbox.completed; delivery waits for the Commander to be
// idle, happens once, and survives a watcher restart between claim and type.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import {
  claimMessage,
  inboxPass,
  inboxView,
  newInboxTracker,
  readReceipts,
  sendInbox,
} from "../src/inbox.ts";
import { appendEvent, ledgerPath, readLedger } from "../src/ledger.ts";
import { REPORT_KIND } from "../src/report.ts";

setDefaultTimeout(60_000);

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-p18-inbox-")));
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

const term = (state: "idle" | "working" | "blocked") =>
  ({
    address: "t1",
    state: "running",
    status: { state },
    labels: {},
  }) as never;

function typer() {
  const typed: string[] = [];
  return {
    typed,
    send: async (_a: string, text: string) => {
      typed.push(text);
    },
  };
}

const kinds = (root: string) =>
  readLedger(ledgerPath(root)).records.map((r) => r.kind);

describe("inbox receipts", () => {
  test("a message to a working Commander stays accepted until it goes idle, then is delivered once", async () => {
    const repo = sampleRepo();
    const r = await sendInbox(repo, "7", "steer left");
    expect(r.request).toMatch(/^[0-9a-f-]{36}$/);
    expect(kinds(repo)).toEqual(["inbox.accepted"]);
    const t = typer();
    const tracker = newInboxTracker();
    // working and blocked: nothing is typed
    for (const s of ["working", "blocked"] as const) {
      const p = await inboxPass(repo, "7", term(s), t.send, tracker);
      expect(p.delivered).toEqual([]);
    }
    expect(t.typed).toEqual([]);
    expect(inboxView(repo, "7")[0]?.state).toBe("accepted");
    // idle: typed once
    const p = await inboxPass(repo, "7", term("idle"), t.send, tracker);
    expect(p.delivered).toEqual([1]);
    expect(t.typed).toHaveLength(1);
    expect(t.typed[0]).toContain("steer left");
    expect(inboxView(repo, "7")[0]?.state).toBe("delivered");
    // more idle passes never type it again
    await inboxPass(repo, "7", term("idle"), t.send, tracker);
    await inboxPass(repo, "7", term("idle"), t.send, newInboxTracker());
    expect(t.typed).toHaveLength(1);
    expect(kinds(repo).filter((k) => k === "inbox.delivered")).toHaveLength(1);
  });

  test("a watcher restart between claim and type never types it twice", async () => {
    const repo = sampleRepo();
    const r = await sendInbox(repo, "7", "steer left");
    // the first watcher claimed it, then died before typing or recording
    expect(claimMessage(repo, "7", r.num, r.request)).toBe(true);
    const t = typer();
    const p = await inboxPass(
      repo,
      "7",
      term("idle"),
      t.send,
      newInboxTracker(),
    );
    expect(p.delivered).toEqual([]);
    expect(t.typed).toEqual([]);
    const rec = readLedger(ledgerPath(repo)).records.find(
      (x) => x.kind === "inbox.delivered",
    );
    expect(rec?.data?.recovered).toBe(true);
    expect(inboxView(repo, "7")[0]?.state).toBe("delivered");
  });

  test("a send that fails after the claim is not retried by the next pass", async () => {
    const repo = sampleRepo();
    await sendInbox(repo, "7", "steer left");
    await expect(
      inboxPass(
        repo,
        "7",
        term("idle"),
        async () => {
          throw new Error("core went away");
        },
        newInboxTracker(),
      ),
    ).rejects.toThrow("core went away");
    const t = typer();
    await inboxPass(repo, "7", term("idle"), t.send, newInboxTracker());
    expect(t.typed).toEqual([]);
  });

  test("two messages are delivered one at a time, the next only after the first completes", async () => {
    const repo = sampleRepo();
    await sendInbox(repo, "7", "one");
    await sendInbox(repo, "7", "two");
    const t = typer();
    const tracker = newInboxTracker();
    await inboxPass(repo, "7", term("idle"), t.send, tracker);
    await inboxPass(repo, "7", term("idle"), t.send, tracker);
    expect(t.typed).toHaveLength(1);
    await inboxPass(repo, "7", term("working"), t.send, tracker);
    const p = await inboxPass(repo, "7", term("idle"), t.send, tracker);
    expect(p.completed).toEqual([1]);
    await inboxPass(repo, "7", term("idle"), t.send, tracker);
    expect(t.typed).toHaveLength(2);
    expect(t.typed[1]).toContain("two");
  });

  test("completed is recorded when the Commander next goes idle", async () => {
    const repo = sampleRepo();
    await sendInbox(repo, "7", "steer left");
    const t = typer();
    const tracker = newInboxTracker();
    await inboxPass(repo, "7", term("idle"), t.send, tracker);
    // still idle right after typing, and not worked yet: not completed
    await inboxPass(repo, "7", term("idle"), t.send, tracker);
    expect(inboxView(repo, "7")[0]?.state).toBe("delivered");
    await inboxPass(repo, "7", term("working"), t.send, tracker);
    expect(inboxView(repo, "7")[0]?.state).toBe("delivered");
    const p = await inboxPass(repo, "7", term("idle"), t.send, tracker);
    expect(p.completed).toEqual([1]);
    expect(inboxView(repo, "7")[0]?.state).toBe("completed");
    expect(kinds(repo)).toEqual([
      "inbox.accepted",
      "inbox.delivered",
      "inbox.completed",
    ]);
  });

  test("completed is also recorded when the Commander reports after the delivery", async () => {
    const repo = sampleRepo();
    await sendInbox(repo, "7", "steer left");
    const t = typer();
    const tracker = newInboxTracker();
    await inboxPass(repo, "7", term("idle"), t.send, tracker);
    await new Promise((r) => setTimeout(r, 5));
    await appendEvent(repo, {
      kind: REPORT_KIND,
      actor: "cmd-7",
      data: { state: "working", line: "on it" },
    });
    // the Commander is working, so only the report can complete it
    const p = await inboxPass(repo, "7", term("working"), t.send, tracker);
    expect(p.completed).toEqual([1]);
    expect(readReceipts(repo).size).toBe(1);
  });

  test("an idle Commander with no work seen completes after the settle time", async () => {
    const repo = sampleRepo();
    await sendInbox(repo, "7", "steer left");
    const t = typer();
    let now = Date.now();
    const o = { now: () => now, settleMs: 1000 };
    await inboxPass(repo, "7", term("idle"), t.send, newInboxTracker(), o);
    now += 500;
    let p = await inboxPass(
      repo,
      "7",
      term("idle"),
      t.send,
      newInboxTracker(),
      o,
    );
    expect(p.completed).toEqual([]);
    now += 1000;
    p = await inboxPass(repo, "7", term("idle"), t.send, newInboxTracker(), o);
    expect(p.completed).toEqual([1]);
  });

  test("inbox list --json shows each message's state and receipt times", async () => {
    const repo = sampleRepo();
    await sendInbox(repo, "7", "steer left");
    await sendInbox(repo, "7", "steer right");
    await inboxPass(repo, "7", term("idle"), typer().send, newInboxTracker());
    const out: string[] = [];
    const code = await main(
      ["inbox", "list", "7", "--json", "--root", repo],
      (l) => out.push(l),
      () => {},
    );
    expect(code).toBe(0);
    const rows = JSON.parse(out.join("\n"));
    expect(rows.map((r: { state: string }) => r.state)).toEqual([
      "delivered",
      "accepted",
    ]);
    expect(rows[0].request).toMatch(/^[0-9a-f-]{36}$/);
    expect(rows[0].acceptedAt).toBeString();
    expect(rows[0].deliveredAt).toBeString();
    expect(rows[0].completedAt).toBeNull();
    expect(rows[1].deliveredAt).toBeNull();
  });
});

describe("FleetView shows each message's state", () => {
  test("the message-state call asks for the JSON list and the lines name each state", async () => {
    const modelFile = join(
      import.meta.dir,
      "..",
      "mods",
      "fleet-view",
      "planmodel.js",
    );
    const m = (await import(modelFile)) as {
      inboxListCall: (
        t: string,
        r?: string,
      ) => [string[], Record<string, unknown>];
      messageStateLines: (rows: unknown) => string[];
    };
    expect(m.inboxListCall("T1", "/r")).toEqual([
      ["inbox", "list", "T1"],
      { all: true, json: true, root: "/r" },
    ]);
    const lines = m.messageStateLines([
      { num: 1, state: "completed", line: "one", handled: true },
      { num: 2, state: "delivered", line: "two", handled: false },
      { num: 3, state: "accepted", line: "three", handled: false },
    ]);
    expect(lines[0]).toBe("0001 completed: one (read)");
    expect(lines[1]).toBe("0002 delivered: two");
    expect(lines[2]).toContain("0003 accepted");
    expect(m.messageStateLines(null)).toEqual([]);
  });
});
