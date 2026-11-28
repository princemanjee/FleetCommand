// P8.SS1.SH1.T47: spend since the first record. A stand-in MemPalace (a Chroma-shaped SQLite file with
// the tables and keys the real one has) holds a Claude Code wing whose logs are partly this machine's own
// session logs, an archived log, a text-only chat wing and a local-model wing; fake session logs sit under a
// temporary home. Checks: no session is counted twice, text is priced from its length at the service's
// rate, local models cost nothing, the start date is the earliest record, MemPalace is read once and kept,
// and `fleetctl spend --period history|month --json` give the same numbers.
// Same command on macOS and Windows: bun test test/spend-history.test.ts
import { Database } from "bun:sqlite";
import { afterAll, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { joinPath, type Platform } from "../src/paths.ts";
import { runSpendCommand } from "../src/spend.ts";
import {
  buildSpendHistory,
  CHARS_PER_TOKEN,
  historyCacheFile,
  textRate,
} from "../src/spend-history.ts";

const p = { platform: process.platform as Platform };
const base = realpathSync(mkdtempSync(joinPath(p, tmpdir(), "fc-hist-")));
const home = joinPath(p, base, "home");
const fleetHome = joinPath(p, base, "fleet-home");
const palaceDir = joinPath(p, base, "palace");
const archive = joinPath(p, base, "archive");
const projects = joinPath(p, home, ".claude", "projects", "C--work");
for (const d of [fleetHome, palaceDir, archive, projects])
  mkdirSync(d, { recursive: true });
afterAll(() => rmSync(base, { recursive: true, force: true }));

const now = new Date(2026, 10, 20, 12); // 20 Nov 2026, local noon
const line = (id: string, day: string, input: number, output: number) =>
  JSON.stringify({
    type: "assistant",
    timestamp: new Date(`${day}T12:00:00`).toISOString(),
    cwd: "C:/work",
    message: {
      id,
      model: "claude-sonnet-4",
      usage: { input_tokens: input, output_tokens: output },
    },
  });

// This machine's session log (also filed in MemPalace), and an archived log of an older session.
const live = joinPath(p, projects, "live-1.jsonl");
writeFileSync(live, `${line("m1", "2026-11-03", 1000, 500)}\n`);
const old = joinPath(p, archive, "old-2.jsonl");
writeFileSync(old, `${line("m2", "2026-02-12", 2_000_000, 100_000)}\n`);
// The same session as the live one, kept in the archive too: counted once.
const oldCopy = joinPath(p, archive, "live-1.jsonl");
writeFileSync(oldCopy, `${line("m1", "2026-11-03", 1000, 500)}\n`);

const chat = [
  "Title: test\nService: ChatGPT\nModels: gpt-4o\nStarted: 2024-05-06T10:00:00Z\n> hello there\nA reply of some length.",
  "> second question\nAnother answer.",
];

function makePalace(extra: { wing: string; file: string; doc: string }[] = []) {
  const file = joinPath(p, palaceDir, "chroma.sqlite3");
  if (existsSync(file)) rmSync(file);
  const db = new Database(file);
  db.run("CREATE TABLE collections (id TEXT PRIMARY KEY, name TEXT)");
  db.run(
    "CREATE TABLE segments (id TEXT PRIMARY KEY, scope TEXT, collection TEXT)",
  );
  db.run(
    "CREATE TABLE embeddings (id INTEGER PRIMARY KEY, segment_id TEXT, embedding_id TEXT)",
  );
  db.run(
    "CREATE TABLE embedding_metadata (id INTEGER, key TEXT, string_value TEXT, int_value INTEGER, float_value REAL, bool_value INTEGER, PRIMARY KEY (id, key))",
  );
  db.run(
    "INSERT INTO collections VALUES ('c1', 'mempalace_drawers'), ('c2', 'mempalace_closets')",
  );
  db.run(
    "INSERT INTO segments VALUES ('s1', 'METADATA', 'c1'), ('s2', 'METADATA', 'c2')",
  );
  let id = 0;
  const add = (
    seg: string,
    wing: string,
    src: string,
    doc: string,
    chunk: number,
  ) => {
    id++;
    db.run("INSERT INTO embeddings VALUES (?, ?, ?)", [id, seg, `e${id}`]);
    const sql =
      "INSERT INTO embedding_metadata (id, key, string_value, int_value) VALUES (?, ?, ?, ?)";
    db.run(sql, [id, "wing", wing, null]);
    db.run(sql, [id, "source_file", src, null]);
    db.run(sql, [id, "chroma:document", doc, null]);
    db.run(sql, [id, "chunk_index", null, chunk]);
  };
  add("s1", "claude_code", live, "live log text", 0);
  add("s1", "claude_code", old, "old log text", 0);
  add("s1", "claude_code", oldCopy, "copy", 0);
  add(
    "s1",
    "claude_code",
    joinPath(p, home, ".claude", "memory.md"),
    "notes",
    0,
  );
  for (const [i, d] of chat.entries())
    add("s1", "chatgpt", joinPath(p, base, "chat.md"), d, i);
  add(
    "s1",
    "lmstudio",
    joinPath(p, base, "local.json"),
    '{\n  "createdAt": 1766510921490\n}',
    0,
  );
  // A closet (the other collection) and a wing that is not AI history are not read.
  add("s2", "chatgpt", joinPath(p, base, "chat.md"), "x".repeat(10_000), 0);
  add("s1", "firstmate", joinPath(p, base, "code.ts"), "y".repeat(10_000), 0);
  for (const e of extra) add("s1", e.wing, e.file, e.doc, 0);
  db.close(true);
  return file;
}

const env = { MEMPALACE_PALACE_PATH: palaceDir, FLEET_HOME: fleetHome };
const opts = { home, fleetHome, env, now };

describe("spend history (P8.SS1.SH1.T47)", () => {
  test("each source once, priced by its method, from the earliest record", () => {
    makePalace();
    const h = buildSpendHistory({ ...opts, refresh: true });
    const by = (id: string) => h.sources.find((s) => s.id === id);
    const logs = by("session-logs:claude");
    expect(logs?.since).toBe("2026-11-03");
    expect(logs?.tokens).toBe(1500);
    expect(logs?.cost_usd).toBe(0.0105);
    // Only the archived session is new: the live one and its copy are already in the session logs.
    const cc = by("claude_code");
    expect(cc?.method).toBe("log-tokens");
    expect(cc?.tokens).toBe(2_100_000);
    expect(cc?.since).toBe("2026-02-12");
    expect(cc?.cost_usd).toBe(7.5);
    expect(cc?.how).toContain("2 already in this machine's session logs");
    // Text: the person's lines as input, the rest as output, at gpt-4o's list price.
    const gpt = by("chatgpt");
    const inChars = "> hello there\n> second question\n".length;
    const allChars = chat.reduce((n, d) => n + d.length + 1, 0);
    const outChars = allChars - inChars;
    const rate = textRate("gpt-4o");
    expect(rate?.input).toBe(2.5);
    expect(gpt?.method).toBe("text-estimate");
    expect(gpt?.tokens).toBe(Math.round(allChars / CHARS_PER_TOKEN));
    expect(gpt?.cost_usd).toBe(
      Math.round(
        (((inChars / CHARS_PER_TOKEN) * 2.5 +
          (outChars / CHARS_PER_TOKEN) * 10) /
          1e6) *
          1e4,
      ) / 1e4,
    );
    expect(gpt?.since).toBe("2024-05-06");
    expect(gpt?.priced).toContain("subscription");
    expect(gpt?.drawers).toBe(2);
    const local = by("lmstudio");
    expect(local?.cost_usd).toBe(0);
    expect(local?.method).toBe("local");
    expect(local?.since).toBe("2025-12-23");
    expect(by("firstmate")).toBeUndefined();
    expect(h.since).toBe("2024-05-06");
    expect(h.estimate).toBe(true);
    const counted = h.sources.filter((s) => s.counted);
    expect(h.total.cost_usd).toBe(
      Math.round(counted.reduce((n, s) => n + s.cost_usd, 0) * 1e4) / 1e4,
    );
    expect(h.total.tokens).toBe(counted.reduce((n, s) => n + s.tokens, 0));
  });

  test("MemPalace is read once and kept; --refresh and age read it again", () => {
    makePalace();
    const first = buildSpendHistory({ ...opts, refresh: true });
    expect(existsSync(historyCacheFile({ fleetHome }))).toBe(true);
    // More history filed: the kept read still answers, so a screen's refresh never searches MemPalace.
    makePalace([
      {
        wing: "grok",
        file: joinPath(p, base, "g.md"),
        doc: "Started: 2023-01-02\nhi",
      },
    ]);
    const kept = buildSpendHistory(opts);
    expect(kept.palace_read_at).toBe(first.palace_read_at);
    expect(kept.sources.find((s) => s.id === "grok")).toBeUndefined();
    const fresh = buildSpendHistory({ ...opts, refresh: true });
    expect(fresh.sources.find((s) => s.id === "grok")?.since).toBe(
      "2023-01-02",
    );
    expect(fresh.since).toBe("2023-01-02");
    makePalace();
    const later = buildSpendHistory({
      ...opts,
      now: new Date(now.getTime() + 8 * 86_400_000),
    });
    expect(later.sources.find((s) => s.id === "grok")).toBeUndefined();
  });

  test("no MemPalace on this machine: the session logs alone, said so", () => {
    const h = buildSpendHistory({
      ...opts,
      env: {
        MEMPALACE_PALACE_PATH: joinPath(p, base, "none"),
        FLEET_HOME: fleetHome,
      },
    });
    expect(h.palace).toBeNull();
    expect(h.palace_note).toBe("no MemPalace on this machine");
    expect(h.sources.map((s) => s.id)).toEqual(["session-logs:claude"]);
  });

  test("fleetctl spend --period history --json gives the same numbers; month falls back to the session logs", async () => {
    makePalace();
    const h = buildSpendHistory({ ...opts, refresh: true });
    const out: string[] = [];
    const err: string[] = [];
    const io = {
      ...opts,
      out: (l: string) => out.push(l),
      err: (l: string) => err.push(l),
    };
    expect(await runSpendCommand(["--period", "history", "--json"], io)).toBe(
      0,
    );
    const j = JSON.parse(out[0] ?? "{}");
    expect(j.total).toEqual(h.total);
    expect(j.since).toBe(h.since);
    expect(j.period).toEqual({ since: h.since, until: "2026-11-20" });
    expect(j.sources.length).toBe(h.sources.length);
    out.length = 0;
    expect(await runSpendCommand(["--period", "history"], io)).toBe(0);
    expect(out[0]).toContain(`since ${h.since} to 2026-11-20`);
    expect(out.join("\n")).toContain("ChatGPT: 2024-05-06");
    expect(
      await runSpendCommand(["--period", "history", "--by", "ship"], io),
    ).toBe(1);
    // StarFleet Command not reachable: the month is the session-log estimate, as on the screens.
    out.length = 0;
    expect(
      await runSpendCommand(
        ["--period", "month", "--json", "--url", "http://127.0.0.1:9"],
        io,
      ),
    ).toBe(0);
    const m = JSON.parse(out[0] ?? "{}");
    expect(m.source).toBe("session-logs");
    expect(m.since).toBe("2026-11-01");
    expect(m.total).toEqual({ tokens: 1500, cost_usd: 0.0105 });
  });
});
