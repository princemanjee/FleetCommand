// The chat-only file beside the ledger (task P10.SS1.SH1.T176): every chat record is written to
// `.fleet/ledger/chat.jsonl` as the ledger is, built from the ledger when missing, always under 512 KiB.
import { afterAll, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CHAT_LOG_MAX,
  CHAT_TEXT_MAX,
  chatFromLedger,
  chatLine,
  chatLogPath,
  newestLines,
} from "../src/chat-log.ts";
import { appendEvent, ledgerPath, makeRecord } from "../src/ledger.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-chatlog-")));
process.env.FLEET_HOME = join(base, "fleet-home");
afterAll(() => rmSync(base, { recursive: true, force: true }));

let n = 0;
function repo(): string {
  const root = join(base, `repo${n++}`);
  mkdirSync(join(root, ".fleet"), { recursive: true });
  return root;
}
const lines = (file: string) =>
  readFileSync(file, "utf8")
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((l) => JSON.parse(l));
const say = (text: string) => ({
  kind: "message.say",
  actor: "first-mate",
  data: { from: "first-mate", to: "admiral", text },
});

describe("chatLine", () => {
  test("keeps the chat kinds and drops the rest", () => {
    for (const kind of [
      "message.say",
      "approval.ask",
      "approval.decide",
      "ship.report",
      "ship.status",
    ]) {
      const raw = JSON.stringify(makeRecord({ kind, actor: "a", data: {} }));
      expect(chatLine(raw)).toBe(`${raw}\n`);
    }
    const other = JSON.stringify(
      makeRecord({ kind: "berth.open", actor: "a", data: {} }),
    );
    expect(chatLine(other)).toBeNull();
    expect(chatLine("not json")).toBeNull();
    expect(chatLine("")).toBeNull();
  });

  test("a very long message is cut so one record never fills the file", () => {
    const raw = JSON.stringify(makeRecord(say("x".repeat(200_000))));
    const out = chatLine(raw) as string;
    expect(Buffer.byteLength(out)).toBeLessThan(CHAT_TEXT_MAX);
    expect(JSON.parse(out).data.text).toContain(
      "the whole message is in the ledger",
    );
  });
});

describe("newestLines", () => {
  test("keeps the newest whole lines that fit", () => {
    expect(newestLines("aa\nbb\ncc\n", 6)).toBe("bb\ncc\n");
    expect(newestLines("aa\nbb\ncc\n", 5)).toBe("cc\n");
    expect(newestLines("aa\n", 1)).toBe("");
  });
});

describe("appendEvent writes the chat file", () => {
  test("a message is in the chat file the moment the append returns; other kinds are not", async () => {
    const root = repo();
    await appendEvent(root, say("hello"), { mirrorDir: null });
    await appendEvent(
      root,
      { kind: "berth.open", actor: "x", data: {} },
      { mirrorDir: null },
    );
    await appendEvent(root, say("second"), { mirrorDir: null });
    const chat = lines(chatLogPath(ledgerPath(root)));
    expect(chat.map((r) => r.data.text)).toEqual(["hello", "second"]);
    // the same records, byte for byte, as the ledger's
    const ledger = lines(ledgerPath(root)).filter(
      (r) => r.kind === "message.say",
    );
    expect(chat).toEqual(ledger);
  });

  test("a ledger written before the chat file existed: the next append builds it from the whole ledger", async () => {
    const root = repo();
    const file = ledgerPath(root);
    mkdirSync(join(root, ".fleet", "ledger"), { recursive: true });
    const old = [
      say("old one"),
      { kind: "berth.open", actor: "x", data: {} },
      say("old two"),
    ]
      .map((i) => JSON.stringify(makeRecord(i)))
      .join("\n");
    writeFileSync(file, `${old}\n`);
    expect(existsSync(chatLogPath(file))).toBe(false);
    // any append builds it, a non-chat one too
    await appendEvent(
      root,
      { kind: "ship.heartbeat", actor: "x", data: {} },
      { mirrorDir: null },
    );
    expect(lines(chatLogPath(file)).map((r) => r.data.text)).toEqual([
      "old one",
      "old two",
    ]);
    await appendEvent(root, say("new"), { mirrorDir: null });
    expect(lines(chatLogPath(file)).map((r) => r.data.text)).toEqual([
      "old one",
      "old two",
      "new",
    ]);
  });

  test("a 2.9 MB ledger of chat: the chat file stays under 512 KiB and keeps the newest", async () => {
    const root = repo();
    const file = ledgerPath(root);
    mkdirSync(join(root, ".fleet", "ledger"), { recursive: true });
    const pad = "p".repeat(1000);
    const big: string[] = [];
    for (let i = 0; i < 2800; i++)
      big.push(JSON.stringify(makeRecord(say(`m${i} ${pad}`))));
    writeFileSync(file, `${big.join("\n")}\n`);
    expect(statSync(file).size).toBeGreaterThan(2_800_000);
    await appendEvent(root, say("newest"), { mirrorDir: null });
    const chat = chatLogPath(file);
    expect(statSync(chat).size).toBeLessThan(CHAT_LOG_MAX);
    const got = lines(chat);
    expect(got.at(-1).data.text).toBe("newest");
    expect(got.at(-2).data.text).toStartWith("m2799 ");
    // and it never passes the cap however much is written after
    for (let i = 0; i < 600; i++) {
      await appendEvent(root, say(`more${i} ${pad}`), { mirrorDir: null });
      expect(statSync(chat).size).toBeLessThan(CHAT_LOG_MAX);
    }
    expect(lines(chat).at(-1).data.text).toStartWith("more599 ");
  });

  test("the chat file built from a ledger equals what appends would have written", () => {
    const recs = [
      say("a"),
      { kind: "x.y", actor: "q", data: {} },
      say("b"),
    ].map((i) => JSON.stringify(makeRecord(i)));
    expect(chatFromLedger(recs.join("\n"))).toBe(`${recs[0]}\n${recs[2]}\n`);
  });
});
