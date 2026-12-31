// Task P10.SS1.SH1.T234: every owner input is kept before anything else runs, and none is ever lost, dropped or
// deduplicated. The owner, 21 Dec 2026 08:54: "FROM NOW ON EVERY MESSAGE I SEND GETS TREATED LIKE GOLD AND HAS A BACK
// UP, A REDUNDANCY TO THE BACK UP, AND A CONTINGENCY TO THE REDUNDANCY".
//
// The window's backup (ownerinputs.js) is tried on real files in a temporary folder. Then each part is killed in
// turn: the window (closed after the backup, before the send: the next window sends it), the store (every send
// fails: the line stays marked and goes once it answers), and the ledger write (the copy fails: marked, retried).
import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { setExecHandler } from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modUrl = (f: string) =>
  pathToFileURL(joinPath(p, import.meta.dir, "..", "mods", "fleet-view", f))
    .href;
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JS
type Any = any;
const core: Any = await import(modUrl("ownerinputs.js"));
const keep: Any = await import(modUrl("ownerkeep.js"));
const drafts: Any = await import(modUrl("drafts.js"));

const base = mkdtempSync(join(tmpdir(), "fc-t234-"));
afterAll(() => {
  keep.setBackupForTest(null);
  rmSync(base, { recursive: true, force: true });
});
let n = 0;

/** The backup over a real folder, with the app's write-if-unchanged. */
function realBackup(dir: string) {
  const io = {
    dir,
    list: async (d: string) => readdir(d).catch(() => []),
    read: async (f: string) => readFile(f, "utf8").catch(() => null),
    write: async (f: string, text: string, expected: string | null) => {
      const now = await readFile(f, "utf8").catch(() => null);
      if (now !== expected) throw new Error("stale snapshot");
      writeFileSync(f, text);
    },
    mkdir: async (d: string) => {
      mkdirSync(d, { recursive: true });
    },
  };
  return core.makeBackup(io);
}
const lines = (dir: string) =>
  readdirSync(dir)
    .filter((f) => f.endsWith(".jsonl"))
    .sort()
    .flatMap((f) =>
      readFileSync(join(dir, f), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l)),
    );

// Task P30.SS1.SH1.T13 (review 1): on the Mac the second answer in a row stayed on "Working…": the first answer's
// "delivered" line was being written when its dialog closed, the app ends a closed view's work, so that write never
// ended and every later append waited behind it. Each append runs through `io.run` (work that belongs to no view).
describe("the backup's appends run as work of no view", () => {
  it("each append goes through io.run when one is given", async () => {
    const dir = join(base, `b${++n}`);
    const runs: string[] = [];
    const io = {
      dir,
      list: async (d: string) => readdir(d).catch(() => []),
      read: async (f: string) => readFile(f, "utf8").catch(() => null),
      write: async (f: string, text: string, expected: string | null) => {
        const now = await readFile(f, "utf8").catch(() => null);
        if (now !== expected) throw new Error("stale snapshot");
        writeFileSync(f, text);
      },
      mkdir: async (d: string) => {
        mkdirSync(d, { recursive: true });
      },
      run: <T>(f: () => Promise<T>) => {
        runs.push("run");
        return f();
      },
    };
    const b = core.makeBackup(io);
    await b.append({ v: 1, id: "a", at: "t", kind: "chat", text: "x" });
    await b.append({ v: 1, receipt: "a", step: "delivered", at: "t" });
    expect(runs).toEqual(["run", "run"]);
    expect(lines(dir).map((l: Any) => l.id ?? l.step)).toEqual([
      "a",
      "delivered",
    ]);
  });
});

describe("the backup file", () => {
  it("every append is on disk and read back; twenty at once are twenty lines; the same words twice are two inputs", async () => {
    const dir = join(base, `b${++n}`);
    const b = realBackup(dir);
    const now = Date.parse("2026-12-21T09:00:00Z");
    await Promise.all(
      Array.from({ length: 20 }, (_x, i) =>
        b.append(
          {
            v: 1,
            id: `i${i}`,
            at: "t",
            kind: "chat",
            text: i < 2 ? "same words" : `w${i}`,
          },
          now,
        ),
      ),
    );
    const all = lines(dir);
    expect(all.length).toBe(20);
    expect(new Set(all.map((x) => x.id)).size).toBe(20);
    expect(all.filter((x) => x.text === "same words").length).toBe(2);
  });

  it("a torn last line (a crash mid-write) costs nothing that came before or after", async () => {
    const dir = join(base, `b${++n}`);
    mkdirSync(dir, { recursive: true });
    const now = Date.parse("2026-12-21T09:00:00Z");
    writeFileSync(
      join(dir, `${core.dayOf(now)}.jsonl`),
      '{"v":1,"id":"a","at":"t","kind":"chat","text":"kept"}\n{"v":1,"id":"b","te',
    );
    await realBackup(dir).append(
      { v: 1, id: "c", at: "t", kind: "chat", text: "after the crash" },
      now,
    );
    expect(
      (await realBackup(dir).readAll()).inputs.map((x: Any) => x.id),
    ).toEqual(["a", "c"]);
  });

  it("a full part starts the next, so every file stays under the app's 1 MiB read; nothing is cut", async () => {
    const dir = join(base, `b${++n}`);
    mkdirSync(dir, { recursive: true });
    const now = Date.parse("2026-12-21T09:00:00Z");
    const big = JSON.stringify({
      v: 1,
      id: "big",
      at: "t",
      kind: "chat",
      text: "x".repeat(core.PART_MAX),
    });
    writeFileSync(join(dir, `${core.dayOf(now)}.jsonl`), `${big}\n`);
    await realBackup(dir).append(
      { v: 1, id: "next", at: "t", kind: "chat", text: "next" },
      now,
    );
    expect(
      readdirSync(dir)
        .filter((f) => f.endsWith(".jsonl"))
        .sort(),
    ).toEqual([`${core.dayOf(now)}-2.jsonl`, `${core.dayOf(now)}.jsonl`]);
    // Read oldest part first: the big input, then the next.
    expect(
      (await realBackup(dir).readAll()).inputs.map((x: Any) => x.id),
    ).toEqual(["big", "next"]);
  });

  it("a window whose folder listing fails still finds every input, and parts still roll over", async () => {
    // The proof window, 21 Dec: listing a home under /var/folders came back empty, and a restart found no input.
    const dir = join(base, `b${++n}`);
    const blind = (d: string) => {
      const b = realBackup(d);
      return b;
    };
    const noList = () => {
      const io = {
        dir,
        list: async () => {
          throw new Error("outside every granted read root");
        },
        read: async (f: string) => readFile(f, "utf8").catch(() => null),
        write: async (f: string, text: string, expected: string | null) => {
          const now = await readFile(f, "utf8").catch(() => null);
          if (now !== expected) throw new Error("stale snapshot");
          writeFileSync(f, text);
        },
        mkdir: async (d: string) => {
          mkdirSync(d, { recursive: true });
        },
      };
      return core.makeBackup(io);
    };
    const now = Date.parse("2026-12-21T09:00:00Z");
    const big = "x".repeat(core.PART_MAX / 2);
    for (let i = 0; i < 5; i++)
      await noList().append(
        {
          v: 1,
          id: `i${i}`,
          at: "t",
          kind: "chat",
          text: i === 4 ? "last" : big,
        },
        now,
      );
    // A new window (a new backup object) with no listing reads them all, in order.
    expect((await noList().readAll()).inputs.map((x: Any) => x.id)).toEqual([
      "i0",
      "i1",
      "i2",
      "i3",
      "i4",
    ]);
    // No part grew past the limit, and the index names each of them.
    for (const f of readdirSync(dir).filter((f) => f.endsWith(".jsonl")))
      expect(readFileSync(join(dir, f), "utf8").length).toBeLessThan(
        core.PART_MAX + core.PART_MAX / 2 + 200,
      );
    expect(
      readFileSync(join(dir, core.INDEX), "utf8").trim().split("\n").length,
    ).toBe(readdirSync(dir).filter((f) => f.endsWith(".jsonl")).length);
    expect((await blind(dir).readAll()).inputs.length).toBe(5);
  });

  it("a folder listing that never answers stops no append and no restore", async () => {
    // The proof window, 21 Dec: a chat line stayed on "Saving…" behind a listing that never answered.
    const dir = join(base, `b${++n}`);
    const hung = () =>
      core.makeBackup({
        dir,
        list: () => new Promise(() => {}),
        read: async (f: string) => readFile(f, "utf8").catch(() => null),
        write: async (f: string, text: string, expected: string | null) => {
          const now = await readFile(f, "utf8").catch(() => null);
          if (now !== expected) throw new Error("stale snapshot");
          writeFileSync(f, text);
        },
        mkdir: async (d: string) => {
          mkdirSync(d, { recursive: true });
        },
      });
    const b = hung();
    await b.append({ v: 1, id: "a", at: "t", kind: "decision", text: "one" });
    await b.append({ v: 1, id: "b", at: "t", kind: "chat", text: "two" });
    expect((await hung().readAll()).inputs.map((x: Any) => x.id)).toEqual([
      "a",
      "b",
    ]);
  });

  it("a backup that cannot be written refuses: the caller sends nothing", async () => {
    const b = core.makeBackup({
      dir: "/nowhere",
      list: async () => [],
      read: async () => null,
      write: async () => {
        throw new Error("disk full");
      },
      mkdir: async () => {},
    });
    await expect(
      b.append({ v: 1, id: "x", at: "t", kind: "chat", text: "y" }),
    ).rejects.toThrow("disk full");
  });
});

// The window's fleetctl, as the tests' stand-in: `owner-inputs keep` answers per input, `say` as the store allows.
type Fleet = { calls: string[][]; storeUp: boolean; ledgerUp: boolean };
function fleetctlStandIn(f: Fleet) {
  setExecHandler(async (_cmd: string, args?: string[]) => {
    const a = (args ?? []).map(String);
    f.calls.push(a);
    if (a.includes("owner-inputs")) {
      const ids = a.flatMap((x, i) => (a[i - 1] === "--id" ? [x] : []));
      return {
        code: 0,
        stdout: JSON.stringify(
          ids.map((id) => ({
            id,
            ledger: f.ledgerUp ? "ok" : "the ledger write failed: EIO",
            copy: "ok",
          })),
        ),
        stderr: "",
      };
    }
    if (a.includes("say") || a.includes("answer"))
      return f.storeUp
        ? { code: 0, stdout: "said 1234abcd in thread 1234abcd", stderr: "" }
        : { code: 1, stdout: "", stderr: "fleetctl say: the store is down" };
    return { code: 0, stdout: "", stderr: "" };
  });
}

describe("killed in turn: the window, the store, the ledger write", () => {
  let dir = "";
  beforeEach(() => {
    dir = join(base, `w${++n}`);
    keep.setBackupForTest(realBackup(dir));
  });

  it("the window closes after the backup and before the send: the next window sends it once, with its id", async () => {
    const f: Fleet = { calls: [], storeUp: true, ledgerUp: true };
    fleetctlStandIn(f);
    const id = await keep.keepInput({
      kind: "chat",
      where: "local:FleetCommand",
      to: "all",
      text: "sent just before the crash",
      act: {
        type: "fleetctl",
        argv: ["say", "all", "sent just before the crash", "--from", "ty"],
      },
    });
    // The window dies here: nothing was sent. A new window starts on the same files.
    f.calls.length = 0;
    keep.setBackupForTest(realBackup(dir));
    await keep.startOwnerInputs();
    await keep.retryNow();
    const says = f.calls.filter((a) => a.includes("say"));
    expect(says.length).toBe(1);
    expect(says[0]).toContain("--input");
    expect(says[0]).toContain(id);
    expect(keep.inputState(id)?.delivered).toBeTruthy();
    expect(
      lines(dir).some((x) => x.receipt === id && x.step === "delivered"),
    ).toBe(true);
  });

  it("the store is down: the line is kept and marked 'Not yet delivered, retrying'; once it answers it lands", async () => {
    const f: Fleet = { calls: [], storeUp: false, ledgerUp: true };
    fleetctlStandIn(f);
    const id = await keep.keepInput({
      kind: "decision",
      where: "P1.D1",
      text: "Two. my words",
      act: {
        type: "fleetctl",
        argv: ["answer", "P1.D1", "--words", "Two. my words"],
      },
    });
    keep.sentFailed(id, "the store is down");
    expect(keep.markOf(id)).toStartWith("Not yet delivered, retrying");
    await keep.retryNow();
    expect(keep.inputState(id)?.delivered).toBeFalsy();
    expect(
      keep
        .waitingInputs((x: Any) => x.kind === "decision")
        .map((s: Any) => s.input.id),
    ).toEqual([id]);
    f.storeUp = true;
    await keep.retryNow();
    expect(keep.inputState(id)?.delivered).toBeTruthy();
    expect(keep.markOf(id)).toBe(null);
    // Restarted, the window does not send it again: its receipt is on disk.
    f.calls.length = 0;
    keep.setBackupForTest(realBackup(dir));
    await keep.startOwnerInputs();
    await keep.retryNow();
    expect(f.calls.filter((a) => a.includes("answer"))).toEqual([]);
  });

  it("the ledger write fails: the line stays marked until the copy lands, then the 'kept' receipt is written", async () => {
    const f: Fleet = { calls: [], storeUp: true, ledgerUp: false };
    fleetctlStandIn(f);
    const id = await keep.keepInput({
      kind: "chat",
      to: "all",
      text: "the ledger refused this",
    });
    await keep.sentOk(id);
    await keep.retryNow();
    expect(keep.inputState(id)?.kept).toBeFalsy();
    expect(keep.markOf(id)).toContain("ledger");
    f.ledgerUp = true;
    await keep.retryNow();
    expect(keep.inputState(id)?.kept).toBeTruthy();
    expect(keep.markOf(id)).toBe(null);
    expect(
      lines(dir)
        .filter((x) => x.receipt === id)
        .map((x) => x.step),
    ).toEqual(["delivered", "kept"]);
  });

  it("the input is on disk before the send starts", async () => {
    const order: string[] = [];
    setExecHandler(async (_c: string, args?: string[]) => {
      if ((args ?? []).includes("say"))
        order.push(
          `say (backup holds it: ${lines(dir).some((x) => x.text === "first")})`,
        );
      return { code: 0, stdout: "[]", stderr: "" };
    });
    const id = await keep.keepInput({
      kind: "chat",
      to: "all",
      text: "first",
      act: { type: "fleetctl", argv: ["say", "all", "first"] },
    });
    order.push("kept");
    keep.sentFailed(id, "x");
    await keep.retryNow();
    expect(order).toEqual(["kept", "say (backup holds it: true)"]);
  });
});

describe("the mark on a line not yet delivered", () => {
  it("names the error, not the first line of a crash", () => {
    // fleetctl say's output in the proof window, 21 Dec, with the ledger made a folder.
    const crash = [
      "590 |   }",
      "591 |   try {",
      "595 |     readSync(fd, b, 0, 1, size - 1);",
      "          ^",
      "EISDIR: illegal operation on a directory, read",
      "      fd: 4,",
      ' syscall: "read",',
      "   errno: -21,",
      '    code: "EISDIR"',
      "",
      "      at lastByteIsNewline (/x/src/ledger.ts:595:5)",
      "Bun v1.5.0 (macOS arm64)",
    ].join("\n");
    expect(core.plainError(crash)).toBe(
      "EISDIR: illegal operation on a directory, read",
    );
    expect(core.plainError("fleetctl say: the store is down")).toBe(
      "fleetctl say: the store is down",
    );
    expect(core.plainError("error: not inside a git repository: .")).toBe(
      "not inside a git repository: .",
    );
    expect(core.plainError("")).toBe("not sent");
  });
});

describe("drafts", () => {
  it("survive a new box (a page switch) and a new window (a restart), and go once sent", async () => {
    const file = join(base, `drafts${++n}.json`);
    const io = {
      file,
      read: async (f: string) => readFile(f, "utf8").catch(() => null),
      write: async (f: string, text: string, expected: string | null) => {
        const now = await readFile(f, "utf8").catch(() => null);
        if (now !== expected) throw new Error("stale");
        writeFileSync(f, text);
      },
      after: (_ms: number, fn: () => void) => {
        queueMicrotask(fn);
        return true;
      },
    };
    const d1 = drafts.makeDrafts(io);
    await d1.load();
    d1.set("form:decision:P1.D1:text", "half an answer");
    d1.set("chat:team", "typed, not sent");
    await d1.flush();
    // A new window reads the file.
    const d2 = drafts.makeDrafts(io);
    await d2.load();
    expect(d2.get("form:decision:P1.D1:text")).toBe("half an answer");
    expect(d2.get("chat:team")).toBe("typed, not sent");
    // Sent: cleared; a newer draft typed meanwhile stays.
    d2.clear("chat:team", "typed, not sent");
    d2.set("form:decision:P1.D1:text", "a newer draft");
    d2.clear("form:decision:P1.D1:text", "half an answer");
    await d2.flush();
    const d3 = drafts.makeDrafts(io);
    await d3.load();
    expect(d3.get("chat:team")).toBe("");
    expect(d3.get("form:decision:P1.D1:text")).toBe("a newer draft");
  });

  // Task P32.SS1.SH2.T14: flush() waited only for the save under way, not for the one that takes the later words.
  it("one flush() during a slow save ends with a draft cleared meanwhile off the disk", async () => {
    const file = join(base, `drafts${++n}.json`);
    const writing = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const d = drafts.makeDrafts({
      file,
      read: async (f: string) => readFile(f, "utf8").catch(() => null),
      write: async (f: string, text: string) => {
        writing.resolve();
        await release.promise;
        writeFileSync(f, text);
      },
      after: () => true,
    });
    await d.load();
    d.set("chat:team", "typed, then sent");
    const first = d.flush();
    await writing.promise;
    d.clear("chat:team", "typed, then sent");
    const second = d.flush();
    release.resolve();
    await second;
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({});
    await first;
  });

  it("a box made again takes its draft (bindDraft)", async () => {
    const mem = drafts.makeDrafts({
      file: "x",
      read: async () => '{"k":"words"}',
      write: async () => {},
      after: () => true,
    });
    drafts.setDraftsForTest(mem);
    let value = "";
    const handlers: Array<() => void> = [];
    const box = {
      value: () => value,
      set_value: (v: string) => {
        value = v;
      },
      on: (_e: string, h: () => void) => handlers.push(h),
    };
    let told = "";
    drafts.bindDraft(box, "k", (d: string) => {
      told = d;
    });
    await mem.load();
    await Promise.resolve();
    expect(value).toBe("words");
    expect(told).toBe("words");
    value = "words and more";
    for (const h of handlers) h();
    expect(mem.get("k")).toBe("words and more");
  });
});
