// Plan task 116: the Memory Alpha backup. A sample archive in a temporary folder is copied to a
// destination that stands in for the second Sector: a folder, and a fake herdr-core that runs the
// destination's own `fleetctl memory backup recv` the way machine.exec would. The real archive
// and hub are never touched. The same command in PowerShell and zsh:
// bun test test/memory-backup.test.ts
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type BackupTarget,
  backupDue,
  readBackupRecord,
  folderTarget,
  hashFile,
  listSources,
  receiveChunk,
  runBackup,
  sectorTarget,
} from "../src/memory-backup.ts";
import { adopt, designate, localSector } from "../src/memory-alpha.ts";
import { runMemoryCommand } from "../src/memory-cli.ts";
import { memoryTick } from "../src/memory-remote-cli.ts";
import { enqueue, readQueue } from "../src/memory-remote.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-mb-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const here = localSector();
let counter = 0;

/** A fleet home and a sample archive adopted in it, this Sector designated. */
function sample() {
  const root = mkdtempSync(join(base, `s${++counter}-`));
  const fleetHome = join(root, "fleet-home");
  const home = join(root, "user");
  const archive = join(root, "palace");
  mkdirSync(join(archive, "seg-1"), { recursive: true });
  mkdirSync(join(home, ".mempalace"), { recursive: true });
  const big = Buffer.alloc(300_000);
  for (let i = 0; i < big.length; i++) big[i] = (i * 31 + 7) % 251;
  writeFileSync(join(archive, "chroma.sqlite3"), "sqlite sample");
  writeFileSync(join(archive, "seg-1", "data.bin"), big);
  writeFileSync(join(archive, "seg-1", "empty.bin"), "");
  writeFileSync(
    join(home, ".mempalace", "knowledge_graph.sqlite3"),
    "kg sample",
  );
  writeFileSync(
    join(home, ".mempalace", "config.json"),
    JSON.stringify({ palace_path: archive }),
  );
  const o = { fleetHome, home, env: {} as Record<string, string | undefined> };
  designate(here as string, o);
  adopt(o);
  return { root, fleetHome, home, archive, o };
}

/** Every copied file under `<dest>/data` with its hash, keyed by path inside the copy. */
function copied(dest: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string, rel: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) walk(join(dir, e.name), `${rel}/${e.name}`);
      else out[`${rel}/${e.name}`] = hashFile(join(dir, e.name));
    }
  };
  walk(join(dest, "data"), "");
  return out;
}

describe.skipIf(here === null)("Memory Alpha backup", () => {
  test("the archive and its side files are copied, then only what changed", async () => {
    const s = sample();
    const dest = join(s.root, "copy");
    const calls: string[] = [];
    const target = folderTarget(dest, "second");
    const counting: BackupTarget = {
      ...target,
      chunk: async (h, d) => {
        calls.push(`${h.rel}@${h.offset}`);
        await target.chunk(h, d);
      },
    };
    const first = await runBackup(counting, { ...s.o, chunkBytes: 100_000 });
    expect(first.sent_files).toBe(listSources(s.o).length);
    expect(first.copy).toMatchObject({ sector: "second", fresh: true });
    expect(
      calls.filter((c) => c.startsWith("palace/seg-1/data.bin")).length,
    ).toBe(3);
    const files = copied(dest);
    expect(Object.keys(files).sort()).toEqual([
      "/palace/chroma.sqlite3",
      "/palace/seg-1/data.bin",
      "/palace/seg-1/empty.bin",
      "/side/config.json",
      "/side/knowledge_graph.sqlite3",
    ]);
    expect(files["/palace/seg-1/data.bin"]).toBe(
      hashFile(join(s.archive, "seg-1", "data.bin")),
    );
    // The copy carries the source's modification time.
    expect(
      Math.floor(
        statSync(join(dest, "data", "palace", "seg-1", "data.bin")).mtimeMs,
      ),
    ).toBe(Math.floor(statSync(join(s.archive, "seg-1", "data.bin")).mtimeMs));

    // Nothing changed: nothing sent.
    calls.length = 0;
    const second = await runBackup(counting, s.o);
    expect(second).toMatchObject({ sent_files: 0, sent_bytes: 0 });
    expect(calls).toEqual([]);

    // One file changed: only it is sent.
    writeFileSync(join(s.archive, "chroma.sqlite3"), "sqlite sample, changed");
    const third = await runBackup(counting, s.o);
    expect(third.sent_files).toBe(1);
    expect(calls).toEqual(["palace/chroma.sqlite3@0"]);
    expect(copied(dest)["/palace/chroma.sqlite3"]).toBe(
      hashFile(join(s.archive, "chroma.sqlite3")),
    );
  });

  test("the hub is paused for the copy and started again, also when the copy fails", async () => {
    const s = sample();
    const events: string[] = [];
    const hub = {
      pause: async () => {
        events.push("pause");
        return true;
      },
      resume: async () => {
        events.push("resume");
      },
    };
    const target = folderTarget(join(s.root, "copy"));
    const ok = await runBackup(
      {
        ...target,
        chunk: async (h, d) => {
          events.push("copy");
          await target.chunk(h, d);
        },
      },
      { ...s.o, hub },
    );
    expect(ok.hub_paused).toBe(true);
    expect(events[0]).toBe("pause");
    expect(events.at(-1)).toBe("resume");
    expect(events.filter((e) => e === "pause").length).toBe(1);

    events.length = 0;
    const failing: BackupTarget = {
      ...folderTarget(join(s.root, "copy2")),
      chunk: async () => {
        throw new Error("link down");
      },
    };
    await expect(runBackup(failing, { ...s.o, hub })).rejects.toThrow(
      "link down",
    );
    expect(events).toEqual(["pause", "resume"]);
    // A hub that was not running is not started by the backup.
    events.length = 0;
    await runBackup(folderTarget(join(s.root, "copy3")), {
      ...s.o,
      hub: {
        pause: async () => false,
        resume: async () => {
          events.push("resume");
        },
      },
    });
    expect(events).toEqual([]);
  });

  test("a copy cut short is resumed from the bytes already there", async () => {
    const s = sample();
    const dest = join(s.root, "copy");
    const real = folderTarget(dest);
    let chunks = 0;
    const cut: BackupTarget = {
      ...real,
      chunk: async (h, d) => {
        if (h.rel.endsWith("data.bin") && h.offset >= 100_000)
          throw new Error("cut");
        chunks++;
        await real.chunk(h, d);
      },
    };
    await expect(
      runBackup(cut, { ...s.o, chunkBytes: 100_000 }),
    ).rejects.toThrow("cut");
    const part = await real.manifest();
    expect(part.parts["palace/seg-1/data.bin"]?.size).toBe(100_000);
    expect(part.files["palace/seg-1/data.bin"]).toBeUndefined();

    const sent: number[] = [];
    const resumed = await runBackup(
      {
        ...real,
        chunk: async (h, d) => {
          sent.push(h.offset);
          await real.chunk(h, d);
        },
      },
      { ...s.o, chunkBytes: 100_000 },
    );
    expect(resumed.resumed_files).toBe(1);
    expect(sent.filter((x) => x > 0)).toEqual([100_000, 200_000]);
    expect(copied(dest)["/palace/seg-1/data.bin"]).toBe(
      hashFile(join(s.archive, "seg-1", "data.bin")),
    );
    expect(chunks).toBeGreaterThan(0);
    // If the file changed meanwhile, the part is not trusted: it starts again from the beginning.
    writeFileSync(
      join(s.archive, "seg-1", "data.bin"),
      Buffer.alloc(250_000, 9),
    );
    const cut2: BackupTarget = {
      ...real,
      chunk: async (h, d) => {
        if (h.rel.endsWith("data.bin") && h.offset >= 100_000)
          throw new Error("cut again");
        await real.chunk(h, d);
      },
    };
    await expect(
      runBackup(cut2, { ...s.o, chunkBytes: 100_000 }),
    ).rejects.toThrow("cut again");
    writeFileSync(
      join(s.archive, "seg-1", "data.bin"),
      Buffer.alloc(260_000, 5),
    );
    const offsets: number[] = [];
    await runBackup(
      {
        ...real,
        chunk: async (h, d) => {
          offsets.push(h.offset);
          await real.chunk(h, d);
        },
      },
      { ...s.o, chunkBytes: 100_000 },
    );
    expect(offsets).toContain(0);
    expect(copied(dest)["/palace/seg-1/data.bin"]).toBe(
      hashFile(join(s.archive, "seg-1", "data.bin")),
    );
  });

  test("the receiving side refuses bad paths and a wrong checksum", () => {
    const dest = join(base, "recv");
    const data = Buffer.from("hello");
    const sha = hashFileOf(data);
    for (const rel of [
      "../x",
      "palace/../../x",
      "/abs",
      "palace\\x",
      "other/x",
      "palace",
    ])
      expect(() =>
        receiveChunk(
          dest,
          { rel, offset: 0, total: 5, sha256: sha, mtime: 1 },
          data,
        ),
      ).toThrow("not a path inside the copy");
    expect(() =>
      receiveChunk(
        dest,
        {
          rel: "palace/a",
          offset: 0,
          total: 5,
          sha256: "0".repeat(64),
          mtime: 1,
        },
        data,
      ),
    ).toThrow("checksum mismatch");
    expect(
      receiveChunk(
        dest,
        { rel: "palace/a", offset: 0, total: 5, sha256: sha, mtime: 1000 },
        data,
      ),
    ).toBe(true);
    expect(readFileSync(join(dest, "data", "palace", "a"), "utf8")).toBe(
      "hello",
    );
  });

  test("through the second Sector's own fleetctl: the same copy over machine exec", async () => {
    const s = sample();
    const destHome = join(s.root, "second-fleet-home");
    // A fake herdr-core: machine.exec runs the destination's recv commands in this process,
    // with the bytes on standard input, as the real core would run its fleetctl.
    const execs: { on: string; argv: string[] }[] = [];
    const client = {
      call: async (
        method: string,
        p: { argv: string[]; on: string; input?: string },
      ) => {
        expect(method).toBe("machine.exec");
        execs.push({ on: p.on, argv: p.argv });
        const out: string[] = [];
        const err: string[] = [];
        const input = Buffer.from(p.input ?? "", "base64");
        const code = await runMemoryCommand(p.argv.slice(2), {
          fleetHome: destHome,
          home: s.home,
          out: (l) => out.push(l),
          err: (l) => err.push(l),
          remote: { stdin: async () => input },
        });
        return {
          code,
          signal: null,
          ms: 1,
          stdout: Buffer.from(out.join("\n")).toString("base64"),
          stderr: Buffer.from(err.join("\n")).toString("base64"),
          timed_out: false,
          truncated: false,
        };
      },
    };
    const target = sectorTarget(client as never, "second-sector");
    const r = await runBackup(target, { ...s.o, chunkBytes: 100_000 });
    expect(r.copy).toMatchObject({ sector: "second-sector", fresh: true });
    expect(execs.every((e) => e.on === "second-sector")).toBe(true);
    expect(
      execs.every((e) => e.argv.slice(1, 4).join(" ") === "memory backup recv"),
    ).toBe(true);
    const files = copied(join(destHome, "memory-alpha-backup"));
    expect(files["/palace/seg-1/data.bin"]).toBe(
      hashFile(join(s.archive, "seg-1", "data.bin")),
    );
    expect((await target.status())?.files).toBe(5);
    const again = await runBackup(target, s.o);
    expect(again.sent_files).toBe(0);
  });

  test("the destination's real command line takes a chunk from standard input", () => {
    const dest = join(base, "cli-dest");
    const data = Buffer.from("over a real process");
    const sha = hashFileOf(data);
    const env = { ...process.env, FLEET_HOME: join(base, "cli-home") };
    const run = (args: string[], input?: Buffer) =>
      spawnSync(
        process.execPath,
        ["src/cli.ts", "memory", "backup", "recv", ...args, "--dest", dest],
        {
          cwd: join(import.meta.dir, ".."),
          env,
          input,
          encoding: "utf8",
        },
      );
    const c = run(
      [
        "chunk",
        "--rel",
        "palace/x.bin",
        "--offset",
        "0",
        "--total",
        String(data.length),
        "--sha256",
        sha,
        "--mtime",
        "1000",
      ],
      data,
    );
    expect(c.status).toBe(0);
    expect(JSON.parse(c.stdout.trim())).toMatchObject({ ok: true, done: true });
    const m = run(["manifest"]);
    expect(JSON.parse(m.stdout.trim()).files["palace/x.bin"].size).toBe(
      data.length,
    );
    const bad = run(
      [
        "chunk",
        "--rel",
        "../x",
        "--offset",
        "0",
        "--total",
        "1",
        "--sha256",
        sha,
        "--mtime",
        "1",
      ],
      Buffer.from("x"),
    );
    expect(bad.status).toBe(1);
  });

  test("fleetctl memory backup --json shows a copy in a second Sector newer than a day", async () => {
    const s = sample();
    const dest = join(s.root, "copy");
    const out: string[] = [];
    const err: string[] = [];
    const events: string[] = [];
    const run = (...args: string[]) =>
      runMemoryCommand(args, {
        ...s.o,
        out: (l) => out.push(l),
        err: (l) => err.push(l),
        remote: {
          backupTarget: folderTarget(dest, "the-second-sector"),
          hubControl: {
            pause: async () => (events.push("pause"), true),
            resume: async () => void events.push("resume"),
          },
        },
      });
    expect(await run("backup", "--json")).toBe(0);
    const j = JSON.parse(out.pop() as string);
    expect(j.ok).toBe(true);
    expect(j.this_sector).toBe(here);
    expect(j.second_sector).toBe(true);
    expect(j.copies[0]).toMatchObject({
      sector: "the-second-sector",
      fresh: true,
    });
    expect(j.copies[0].age_seconds).toBeLessThan(86_400);
    expect(j.hub_paused).toBe(true);
    expect(events).toEqual(["pause", "resume"]);
    // The settings keep the last copy; status asks the destination itself.
    expect(readBackupRecord(s.o).last?.fresh).toBe(true);
    expect(await run("backup", "status", "--json")).toBe(0);
    const st = JSON.parse(out.pop() as string);
    expect(st.destination_reachable).toBe(true);
    expect(st.copies[0].files).toBe(5);
    expect(err).toEqual([]);
  });

  test("a Sector that does not hold the archive refuses, naming where to run it", async () => {
    const s = sample();
    designate(here === "windows" ? "macos" : "windows", s.o);
    const err: string[] = [];
    const code = await runMemoryCommand(["backup", "--json"], {
      ...s.o,
      out: () => {},
      err: (l) => err.push(l),
      remote: { backupTarget: folderTarget(join(s.root, "copy")) },
    });
    expect(code).toBe(1);
    expect(err.join("\n")).toContain("fleetctl --fleet");
  });

  test("the schedule: due when none was made or the last is old; the tick makes it and sends the queue", async () => {
    const s = sample();
    const out: string[] = [];
    const base2 = { ...s.o, out: (l: string) => out.push(l), err: () => {} };
    expect(backupDue(s.o)).toBe(false);
    expect(
      await runMemoryCommand(["backup", "schedule", "12"], { ...base2 }),
    ).toBe(0);
    expect(backupDue(s.o)).toBe(true);
    const dest = join(s.root, "copy");
    const log: string[] = [];
    await enqueue({ wing: "w", room: "r", content: "waiting" }, s.o);
    // The tick tries the queue (no hub answers, so it waits) and makes the due backup.
    await memoryTick(
      { ...base2, backupTarget: folderTarget(dest, "second"), timeoutMs: 500 },
      (l) => log.push(l),
    );
    expect(log.some((l) => l.startsWith("memory backup: "))).toBe(true);
    expect(readQueue(s.o).length).toBe(1);
    expect(backupDue(s.o)).toBe(false);
    // Twelve hours later it is due again.
    expect(backupDue(s.o, Date.now() + 13 * 3_600_000)).toBe(true);
    expect(
      await runMemoryCommand(["backup", "schedule", "off"], { ...base2 }),
    ).toBe(0);
    expect(backupDue(s.o, Date.now() + 99 * 3_600_000)).toBe(false);
  });
});

function hashFileOf(data: Buffer): string {
  const f = join(base, `h-${++counter}`);
  writeFileSync(f, data);
  return hashFile(f);
}
