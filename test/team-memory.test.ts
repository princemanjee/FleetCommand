import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import {
  indexPath,
  LedgerMemory,
  type MemoryBackend,
  runTeamMemoryCommand,
} from "../src/team-memory.ts";

setDefaultTimeout(60_000);

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-memory-")));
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

describe("team memory", () => {
  test("an entry stored with remember is returned by recall for one of its words", async () => {
    const root = sampleRepo();
    const mem: MemoryBackend = new LedgerMemory(root, o);
    const e = await mem.store({
      kind: "note",
      text: "The gateway listens on a loopback port",
      tags: ["network"],
    });
    for (const w of ["gateway", "LOOPBACK", "port", "network"]) {
      const hits = await mem.recall(w);
      expect(hits.map((h) => h.id)).toEqual([e.id]);
    }
    expect(await mem.recall("gate")).toHaveLength(0);
    expect(await mem.recall("gateway socket")).toHaveLength(0);
  });

  test("search matches word starts and ranks by terms matched; decisions carry their reason", async () => {
    const root = sampleRepo();
    const mem = new LedgerMemory(root, o);
    await mem.store({ kind: "note", text: "Windows build is slow" });
    const d = await mem.store({
      kind: "decision",
      text: "Cache the windows build output",
      why: "speed",
      actor: "mate",
    });
    const hits = await mem.search("windows cach");
    expect(hits[0]?.id).toBe(d.id);
    expect(hits[0]?.kind).toBe("decision");
    expect(hits[0]?.why).toBe("speed");
    expect(hits).toHaveLength(2);
    expect(await mem.search("speed")).toHaveLength(1);
    expect(await mem.search("zzz")).toHaveLength(0);
  });

  test("the index is rebuilt from the ledger when missing; bad input is refused", async () => {
    const root = sampleRepo();
    const mem = new LedgerMemory(root, o);
    await mem.store({ kind: "note", text: "alpha beta" });
    expect(await mem.recall("alpha")).toHaveLength(1);
    rmSync(indexPath(root));
    expect(await mem.recall("beta")).toHaveLength(1);
    expect(existsSync(indexPath(root))).toBe(true);
    await expect(
      mem.store({ kind: "note", text: "two\nlines" }),
    ).rejects.toThrow("single line");
    await expect(mem.recall("  ")).rejects.toThrow("word");
  });

  test("the commands work through the command line and a replaceable backend", async () => {
    const root = sampleRepo();
    const out: string[] = [];
    const err: string[] = [];
    const run = (cmd: string, args: string[]) =>
      runTeamMemoryCommand(cmd as "recall", [...args, "--root", root], {
        out: (l) => out.push(l),
        err: (l) => err.push(l),
        env: {},
      });
    expect(
      await run("remember", ["the harbour has two piers", "--tag", "port"]),
    ).toBe(0);
    expect(await run("decide", ["use pier two", "--why", "deeper water"])).toBe(
      0,
    );
    out.length = 0;
    expect(await run("recall", ["piers"])).toBe(0);
    expect(out.join("\n")).toContain("the harbour has two piers");
    out.length = 0;
    expect(await run("search", ["deeper"])).toBe(0);
    expect(out.join("\n")).toContain("use pier two");
    expect(await run("remember", [])).toBe(1);
    expect(err.join("\n")).toContain("remember <text>");

    const fake: MemoryBackend = {
      store: async (e) => ({
        id: "x",
        ts: "2026-01-01T00:00:00Z",
        tags: [],
        ...e,
      }),
      recall: async () => [],
      search: async () => [],
    };
    out.length = 0;
    await runTeamMemoryCommand("remember", ["hi"], {
      out: (l) => out.push(l),
      err: () => {},
      backend: fake,
    });
    expect(out).toEqual(["remembered x"]);
  });

  test("fleetctl main routes the commands", async () => {
    const root = sampleRepo();
    const prev = process.cwd();
    process.chdir(root);
    try {
      expect(await main(["remember", "main routes this"])).toBe(0);
      expect(await main(["recall", "routes"])).toBe(0);
    } finally {
      process.chdir(prev);
    }
  });
});
