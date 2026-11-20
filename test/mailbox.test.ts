import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import {
  acknowledge,
  inbox,
  indexPath,
  mailboxView,
  say,
  thread,
} from "../src/mailbox.ts";

setDefaultTimeout(60_000);

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-mailbox-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

let n = 0;
function sampleRepo(): string {
  const dir = join(base, `repo${n++}`);
  mkdirSync(dir);
  const r = spawnSync("git", ["init", "-q"], {
    cwd: dir,
    env: { ...process.env, GIT_CONFIG_COUNT: "0" },
  });
  if (r.status !== 0) throw new Error("git init failed");
  commission(dir, { fleetHome: join(base, "fleet-home") });
  return dir;
}

const o = { mirrorDir: null };

describe("mailbox", () => {
  test("two agents exchange a message: the inbox shows it once, then acknowledged", async () => {
    const root = sampleRepo();
    const sent = await say(root, "alice", "bob", "ready for review", o);
    const first = inbox(root, "bob", o);
    expect(first).toHaveLength(1);
    expect(first[0]?.text).toBe("ready for review");
    expect(first[0]?.from).toBe("alice");
    expect(first[0]?.acked).toBeUndefined();
    expect(inbox(root, "alice", o)).toHaveLength(0);

    const [a] = await acknowledge(root, "bob", [sent.id], o);
    expect(a?.newly).toBe(true);
    const after = inbox(root, "bob", o);
    expect(after).toHaveLength(1);
    expect(after[0]?.acked).toBeDefined();
    expect(inbox(root, "bob", { ...o, unread: true })).toHaveLength(0);
    // A second acknowledge changes nothing.
    const [b] = await acknowledge(root, "bob", [sent.id.slice(0, 8)], o);
    expect(b?.newly).toBe(false);
  });

  test("threads group replies; only the recipient may acknowledge", async () => {
    const root = sampleRepo();
    const m1 = await say(root, "alice", "bob", "question", o);
    const m2 = await say(root, "bob", "alice", "answer", {
      ...o,
      thread: m1.id,
    });
    await say(root, "alice", "bob", "other topic", o);
    expect(thread(root, m1.id, o).map((m) => m.text)).toEqual([
      "question",
      "answer",
    ]);
    expect(thread(root, m2.id.slice(0, 8), o)).toHaveLength(2);
    await expect(acknowledge(root, "alice", [m1.id], o)).rejects.toThrow(
      "not sent to alice",
    );
  });

  test("the index is rebuilt from the ledger when missing, and the admiral's view counts", async () => {
    const root = sampleRepo();
    const m = await say(root, "alice", "admiral", "need a decision", o);
    await say(root, "alice", "bob", "hi", o);
    await acknowledge(root, "admiral", [m.id], o);
    rmSync(indexPath(root));
    expect(inbox(root, "admiral", o)[0]?.acked).toBeDefined();
    const v = mailboxView(root, o);
    expect(v.admiral).toHaveLength(0);
    expect(v.agents).toEqual([
      { agent: "admiral", total: 1, unread: 0 },
      { agent: "bob", total: 1, unread: 1 },
    ]);
  });

  test("the command line", async () => {
    const root = sampleRepo();
    const out: string[] = [];
    const err: string[] = [];
    const run = (...a: string[]) =>
      main(
        [...a, "--root", root],
        (l) => out.push(l),
        (l) => err.push(l),
      );
    expect(await run("say", "bob", "hello", "--from", "alice")).toBe(0);
    expect(await run("mailbox", "inbox", "bob")).toBe(0);
    expect(out.at(-1)).toContain("alice -> bob  [new]  hello");
    const id = (out.at(-1) as string).split(" ")[0] as string;
    expect(await run("mailbox", "ack", "bob", id)).toBe(0);
    expect(await run("mailbox", "inbox", "bob")).toBe(0);
    expect(out.at(-1)).toContain("[acknowledged]");
    expect(await run("thread", id)).toBe(0);
    expect(await run("mailbox", "view")).toBe(0);
    delete process.env.FLEET_AGENT;
    expect(await run("say", "bob", "no sender")).toBe(1);
    expect(err.at(-1)).toContain("who is speaking");
  });
  test("say --task records the task without making it a thread", async () => {
    const root = sampleRepo();
    const out: string[] = [];
    const err: string[] = [];
    const run = (...a: string[]) =>
      main(
        [...a, "--root", root],
        (l) => out.push(l),
        (l) => err.push(l),
      );
    expect(
      await run(
        "say",
        "bob",
        "hi",
        "--from",
        "ty",
        "--thread",
        "P1.SS1.SH1.T1",
      ),
    ).toBe(1);
    expect(
      await run("say", "bob", "hi", "--from", "ty", "--task", "P1.SS1.SH1.T1"),
    ).toBe(0);
    const recs = JSON.parse(
      readFileSync(join(root, ".fleet", "ledger", "events.jsonl"), "utf8")
        .trim()
        .split("\n")
        .at(-1) as string,
    );
    expect(recs.data.task).toBe("P1.SS1.SH1.T1");
    expect(recs.data.thread).toBeUndefined();
  });

  // B24r: the recipient is an agent, not a task, so the refusal says so.
  test("a recipient that is not a task or agent name is refused as such", async () => {
    const root = sampleRepo();
    const out: string[] = [];
    const err: string[] = [];
    const code = await main(
      ["say", "a b", "hi", "--from", "al", "--root", root],
      (l) => out.push(l),
      (l) => err.push(l),
    );
    expect(code).toBe(1);
    expect(out).toEqual([]);
    expect(err.join("\n")).toContain(
      'recipient "a b" is not a task or agent name',
    );
  });
});
