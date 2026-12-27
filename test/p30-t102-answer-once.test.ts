// Task P30.SS1.SH1.T102: an answer to several waiting lines is written once. One answer of the First Mate stood in the
// ledger four times within two seconds, once in the thread of each line the owner had waiting: the chat window reads
// the answer back once per waiting line, and each read wrote it (`fleetctl say --once`, whose check looked only at that
// line's own thread). It is one event now, naming the lines it answers.
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recordChatAnswers } from "../src/chat-answer.ts";
import { commission } from "../src/commission.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import {
  type Message,
  mailboxView,
  runMailboxCommand,
  saidIn,
  say,
  thread,
} from "../src/mailbox.ts";

let tmp = "";
let repo = "";
let n = 0;
const prevHome = process.env.FLEET_HOME;
beforeAll(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "fc-p30-t102-")));
  process.env.FLEET_HOME = join(tmp, "home");
});
afterAll(() => {
  if (prevHome === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = prevHome;
  rmSync(tmp, { recursive: true, force: true });
});
beforeEach(async () => {
  repo = join(tmp, `Proj${++n}`);
  spawnSync("git", ["init", "-q", repo]);
  await commission(repo);
});

const answers = () =>
  readLedger(ledgerPath(repo)).records.filter(
    (r) => r.kind === "message.say" && r.data?.from === "first-mate",
  );
/** A line the owner typed to the First Mate from the chat. */
const line = (text: string) =>
  say(repo, "ty", "first-mate", text, { delivered: "terminal" });
const sayArgs = (m: Message, text: string, once: boolean) => [
  "admiral",
  text,
  "--from",
  "first-mate",
  "--thread",
  m.id.slice(0, 8),
  "--delivered",
  "terminal",
  ...(once ? ["--once"] : []),
  "--root",
  repo,
];
/** What the window does for the line `m` when its answer is read from the terminal. */
async function readBack(m: Message, text: string, once = true) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runMailboxCommand("say", sayArgs(m, text, once), {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
  });
  expect([code, err]).toEqual([0, []]);
  return out[0] ?? "";
}
const heard = (m: Message) =>
  saidIn(repo, m.thread, "first-mate", "admiral").map((x) => x.text);

describe("T102: the window reads one answer back for each waiting line", () => {
  it("three lines, one answer: one event, naming the three lines, and each counts as answered", async () => {
    const three = [
      await line("one?"),
      await line("two?"),
      await line("three?"),
    ];
    const out: string[] = [];
    for (const m of three) out.push(await readBack(m, "All three are done."));

    expect(answers().map((r) => r.data)).toEqual([
      {
        from: "first-mate",
        to: "admiral",
        text: "All three are done.",
        thread: three[0]?.id,
        delivered: "terminal",
        answers: three.map((m) => m.id),
        answersFrom: "waiting",
      },
    ]);
    // The window drops its own copy once the ledger holds the ids it is told.
    const id = answers()[0]?.id.slice(0, 8);
    expect(out[0]).toStartWith(`said ${id} in thread `);
    for (const o of out.slice(1))
      expect(o).toStartWith(`already said ${id} in thread `);
    for (const m of three) expect(heard(m)).toEqual(["All three are done."]);
    for (const m of three)
      expect(thread(repo, m.id.slice(0, 8)).map((x) => x.text)).toEqual([
        m.text,
        "All three are done.",
      ]);
    expect(mailboxView(repo).admiral.length).toBe(1);
  });

  it("four `fleetctl say` processes at the same time still write one", async () => {
    const four: Message[] = [];
    for (const t of ["a?", "b?", "c?", "d?"]) four.push(await line(t));
    const cli = join(import.meta.dir, "..", "src", "cli.ts");
    const runs = four.map((m) =>
      Bun.spawn(
        [process.execPath, cli, "say", ...sayArgs(m, "Yes to all.", true)],
        { env: { ...process.env }, stdout: "ignore", stderr: "ignore" },
      ),
    );
    expect(await Promise.all(runs.map((p) => p.exited))).toEqual([0, 0, 0, 0]);
    expect(answers().length).toBe(1);
    for (const m of four) expect(heard(m)).toEqual(["Yes to all."]);
  }, 60_000);

  it("a long answer, cut into several ledger lines, is whole in each line's thread", async () => {
    const a = await line("one?");
    const b = await line("two?");
    const first = "x ".repeat(230).trim();
    await readBack(a, first);
    await readBack(a, "and the rest", false);
    expect(await readBack(b, first)).toStartWith("already said");
    expect(answers().length).toBe(2);
    for (const m of [a, b]) expect(heard(m)).toEqual([first, "and the rest"]);
  });

  it("a line that got an answer of its own still gets it written", async () => {
    const a = await line("one?");
    const b = await line("two?");
    await readBack(a, "Done.");
    await readBack(b, "Done with the second one too.");
    expect(heard(b)).toContain("Done with the second one too.");
    expect(heard(a)).toEqual(["Done."]);
  });

  it("a line written before an earlier answer, or after this one, is not named", async () => {
    await line("never answered");
    const a = await line("one?");
    await say(repo, "first-mate", "admiral", "Yes.", { thread: a.thread });
    const b = await line("two?");
    await readBack(b, "Also yes.");
    const c = await line("three?");
    expect(answers().at(-1)?.data).toEqual({
      from: "first-mate",
      to: "admiral",
      text: "Also yes.",
      thread: b.id,
      delivered: "terminal",
    });
    expect(heard(c)).toEqual([]);
    // The same words later answer the new line.
    await readBack(c, "Also yes.");
    expect(heard(c)).toEqual(["Also yes."]);
  });

  it("an old ledger, one event in each thread, is read as before", async () => {
    const two = [await line("one?"), await line("two?")];
    for (const m of two)
      await say(repo, "first-mate", "admiral", "Same words.", {
        thread: m.thread,
        delivered: "terminal",
      });
    for (const m of two) {
      expect(heard(m)).toEqual(["Same words."]);
      expect(await readBack(m, "Same words.")).toStartWith("already said");
    }
    expect(answers().length).toBe(2);
  });
});

describe("T102: the First Mate's Stop hook, which reads its transcript", () => {
  type Said = { user?: string; mate?: string; hook?: string };
  /** One stop of a First Mate whose transcript holds `entries`; what the hook noted. */
  async function stop(entries: Said[]) {
    const f = join(tmp, `transcript-${n}.jsonl`);
    const screen = `[Screen: page overview · chat kept in ${repo}]`;
    const rows = entries.map((e, i) => ({
      uuid: `u${i}`,
      timestamp: new Date().toISOString(),
      type: e.mate === undefined ? "user" : "assistant",
      ...(e.hook === undefined ? {} : { isMeta: true }),
      message: {
        content: [
          {
            type: "text",
            text:
              e.mate ??
              (e.hook === undefined
                ? `${screen}\n${e.user}`
                : `Stop hook feedback:\n${e.hook}`),
          },
        ],
      },
    }));
    writeFileSync(f, `${rows.map((r) => JSON.stringify(r)).join("\n")}\n`);
    return await recordChatAnswers(f, {
      home: join(tmp, `home-${n}`),
      waitMs: 0,
      sleep: async () => {},
    });
  }

  it("names every line that came in before the answer, and the window then writes nothing", async () => {
    const three = [
      await line("one?"),
      await line("two?"),
      await line("three?"),
    ];
    await stop([
      { user: "one?" },
      { user: "two?" },
      { user: "three?" },
      { mate: "| Part | State |\n|---|---|\n| all three | **done** |" },
    ]);
    expect(answers().length).toBe(1);
    expect(answers()[0]?.data).toMatchObject({
      thread: three[2]?.id,
      answers: three.map((m) => m.id),
      answersFrom: "transcript",
    });
    // The terminal draws the table with other characters and words around it.
    for (const m of three)
      expect(
        await readBack(m, "Part State │ all three │ done, that is"),
      ).toStartWith("already said");
    expect(answers().length).toBe(1);
    for (const m of three) expect(heard(m).length).toBe(1);
  });

  it("the window first: the hook writes nothing", async () => {
    const two = [await line("one?"), await line("two?")];
    await readBack(two[0] as Message, "Both are done.");
    const notes = await stop([
      { user: "one?" },
      { user: "two?" },
      { mate: "Both are **done**." },
    ]);
    expect(notes[0]).toStartWith("chat answer already kept");
    expect(answers().length).toBe(1);
  });

  it("lines answered one by one keep their own answers, also when the window was first", async () => {
    const a = await line("one?");
    const b = await line("two?");
    await readBack(a, "The first is done.");
    await stop([
      { user: "one?" },
      { mate: "The first is done." },
      { user: "two?" },
      { mate: "The second is not." },
    ]);
    expect(answers().map((r) => r.data?.text)).toEqual([
      "The first is done.",
      "The second is not.",
    ]);
    expect(answers()[1]?.data).toMatchObject({ thread: b.id });
    expect(answers()[1]?.data?.answers).toBeUndefined();
  });

  it("a hook's words before the answer do not take it: the next final words are the line's, once (P30.SS2.SH4.T7)", async () => {
    const a = await line("one?");
    const b = await line("two?");
    await stop([
      { user: "one?" },
      { hook: "Fleet wake: 1 item." },
      { mate: "Wake handled." },
      { user: "two?" },
      { mate: "Yes." },
    ]);
    expect(answers().length).toBe(2);
    expect(heard(a)).toEqual(["Wake handled."]);
    expect(heard(b)).toEqual(["Yes."]);
  });
});
