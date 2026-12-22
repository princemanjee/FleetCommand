// Plan task 119: moving Memory Alpha to another Sector. Two stand-in Sectors, "windows"
// (platform win32) and "macos" (platform darwin), each with its own fleet home, user home
// (.mempalace/config.json and side files), sample SQLite archive, secret store and a real
// SQLite-backed fake hub process (test/fixtures/fake-mempalace-hub.ts). Nothing real is
// touched. The same command on macOS and Windows: bun test test/migrate-memory.test.ts
import { Database } from "bun:sqlite";
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { connect, createServer as createTcp } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  adopt,
  checkHealth,
  countArchiveEntries,
  designate,
  readMemPalaceSettings,
} from "../src/memory-alpha.ts";
import { folderTarget, hashFile, runBackup } from "../src/memory-backup.ts";
import { runMemoryCommand } from "../src/memory-cli.ts";
import {
  fileEntry,
  type OpenTunnel,
  readFilingHold,
  readQueue,
  searchMemory,
  subspaceSitrep,
} from "../src/memory-remote.ts";
import {
  type AgentEnv,
  type Endpoint,
  localEndpoint,
  readAnyMigration,
  remoteEndpoint,
  runMigrate,
} from "../src/migrate.ts";
import {
  estimateTransfer,
  inspectArchiveSourcePaths,
  type MemoryAgentEnv,
  type MemoryMigrationState,
  memoryAgentOp,
  REAL_ARCHIVE_BYTES,
  verifyArchiveOpens,
} from "../src/migrate-memory.ts";
import type { Platform } from "../src/paths.ts";
import {
  readSecret,
  type SecretBackend,
  storeSecret,
} from "../src/secret-store.ts";

setDefaultTimeout(120_000);

const FAKE_HUB = join(import.meta.dir, "fixtures", "fake-mempalace-hub.ts");
const HUB_TOKEN = "mig-test-tok";
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-mgm-")));
const kids: ChildProcess[] = [];

// Bug B2: killing the fake hubs and deleting at once failed now and then on Windows with
// EBUSY, because a hub that had not yet exited still held its SQLite archive open. Wait for
// every hub to exit, then delete with retries while Windows lets go of the files.
afterAll(async () => {
  await Promise.all(
    kids.map(
      (k) =>
        new Promise<void>((resolve) => {
          if (k.exitCode !== null || k.signalCode !== null) return resolve();
          const timer = setTimeout(resolve, 10_000);
          k.once("exit", () => {
            clearTimeout(timer);
            resolve();
          });
          k.kill();
        }),
    ),
  );
  for (let attempt = 1; ; attempt++) {
    try {
      rmSync(base, { recursive: true, force: true });
      return;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      const busy = code === "EBUSY" || code === "EPERM" || code === "ENOTEMPTY";
      if (!busy || attempt >= 40) throw e;
      await new Promise((r) => setTimeout(r, 250));
    }
  }
});

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = createTcp();
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
  });
}

function memoryBackend(): SecretBackend {
  const m = new Map<string, string>();
  return {
    get: async (k) => m.get(JSON.stringify(k)) ?? null,
    set: async (k, v) => {
      m.set(JSON.stringify(k), v);
    },
    remove: async (k) => m.delete(JSON.stringify(k)),
  };
}

/** An in-process TCP forwarder standing in for `ssh -L` between Sectors. */
function makeForwarder(portOfSector: (sector: string) => number): OpenTunnel {
  return async (sector, remote) => {
    const targetPort = portOfSector(sector) || remote.port;
    const server = createTcp((c) => {
      const up = connect({ host: "127.0.0.1", port: targetPort });
      up.on("error", () => c.destroy());
      c.on("error", () => up.destroy());
      c.pipe(up);
      up.pipe(c);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    const localPort = (server.address() as { port: number }).port;
    return {
      base: `http://127.0.0.1:${localPort}`,
      close: () => {
        server.close();
      },
    };
  };
}

interface MaSector {
  name: string;
  platform: Platform;
  root: string;
  userHome: string;
  fleetHome: string;
  archive: string;
  backupDir: string;
  port: number;
  procs: ChildProcess[];
  secrets: SecretBackend;
  version: string | null;
  program: boolean;
  repairedCount: number;
  memAgent: MemoryAgentEnv;
  agent: AgentEnv;
  ep: Endpoint;
  openTunnel: OpenTunnel;
}

let seq = 0;

async function makeSector(
  name: string,
  platform: Platform,
  designated: string,
  ports: Map<string, number>,
  o: { version?: string | null; free?: number } = {},
): Promise<MaSector> {
  const root = join(base, `s${++seq}-${name}`);
  const userHome = join(root, "user");
  const fleetHome = join(root, "fleet-home");
  const archive = join(userHome, ".mempalace", "palace");
  const backupDir = join(fleetHome, "memory-alpha-backup");
  mkdirSync(fleetHome, { recursive: true });
  mkdirSync(userHome, { recursive: true });
  const port = await freePort();
  ports.set(name, port);

  const s: MaSector = {
    name,
    platform,
    root,
    userHome,
    fleetHome,
    archive,
    backupDir,
    port,
    procs: [],
    secrets: memoryBackend(),
    version: o.version === undefined ? "2.4.0" : o.version,
    program: o.version !== null,
    repairedCount: 0,
    memAgent: {} as MemoryAgentEnv,
    agent: {} as AgentEnv,
    ep: {} as Endpoint,
    openTunnel: makeForwarder((sec) => ports.get(sec) ?? port),
  };

  // Store fleet settings and hub bearer token.
  writeFileSync(
    join(fleetHome, "settings.json"),
    JSON.stringify({
      schema_version: 1,
      fleet_name: name,
      memory_alpha_sector: designated,
      starfleet_command: null,
    }),
  );
  await storeSecret("memory-alpha-token", HUB_TOKEN, {
    backend: s.secrets,
    home: userHome,
    fleetHome,
  });

  const health = async () =>
    (await checkHealth(`http://127.0.0.1:${s.port}`, 400)).reachable;

  const stopHubProc = async () => {
    for (const k of s.procs) k.kill();
    s.procs.length = 0;
    for (let i = 0; i < 60; i++) {
      if (!(await health())) return;
      await new Promise((r) => setTimeout(r, 100));
    }
  };

  const startHubProc = async (
    _requestedPort: number,
    opts: { publicAddress?: string; token?: string; archiveDir: string },
  ) => {
    await stopHubProc();
    const kid = spawn(
      process.execPath,
      [FAKE_HUB, String(s.port), opts.archiveDir],
      {
        env: {
          ...process.env,
          MEMPALACE_PALACE_PATH: opts.archiveDir,
          ...(opts.token ? { MEMPALACE_MCP_HTTP_TOKEN: opts.token } : {}),
        },
        stdio: "ignore",
      },
    );
    kids.push(kid);
    s.procs.push(kid);
    for (let i = 0; i < 100; i++) {
      if (await health()) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    return { address: `http://127.0.0.1:${s.port}`, terminal: `t-${name}` };
  };

  s.memAgent = {
    home: userHome,
    fleetHome,
    env: { FLEET_HOME: fleetHome, PATH: "" },
    platform,
    archiveDir: archive,
    names: [name],
    secrets: { backend: s.secrets },
    mempalace: () => ({
      path: s.program ? `${name}-mempalace` : null,
      version: s.program ? s.version : null,
    }),
    freeBytes: () => o.free ?? 50 * 1024 ** 3,
    openTunnel: s.openTunnel,
    backupDest: backupDir,
    hub: {
      start: startHubProc,
      stop: stopHubProc,
      health,
    },
    repairArchive: async (archiveDir) => {
      s.repairedCount++;
      const marker = join(archiveDir, ".index-needs-repair");
      if (existsSync(marker)) unlinkSync(marker);
    },
    startWaitSeconds: 20,
  };

  s.agent = {
    home: userHome,
    fleetHome,
    env: { FLEET_HOME: fleetHome, PATH: "" },
    names: [name],
    secrets: { backend: s.secrets },
    memory: s.memAgent,
  };
  s.ep = localEndpoint(name, s.agent);
  return s;
}

/** Populate a sample archive on `s`, adopt it, and start its SQLite-backed fake hub. */
async function seedArchive(
  s: MaSector,
  initialDrawers: {
    wing: string;
    room: string;
    content: string;
    source_file?: string;
  }[],
): Promise<void> {
  mkdirSync(join(s.archive, "seg-01"), { recursive: true });
  mkdirSync(join(s.userHome, ".mempalace"), { recursive: true });

  const db = new Database(join(s.archive, "chroma.sqlite3"));
  db.run(
    "CREATE TABLE drawers (id INTEGER PRIMARY KEY AUTOINCREMENT, wing TEXT NOT NULL, room TEXT NOT NULL, content TEXT NOT NULL, source_file TEXT, added_by TEXT)",
  );
  for (const d of initialDrawers) {
    db.query(
      "INSERT INTO drawers (wing, room, content, source_file, added_by) VALUES (?, ?, ?, ?, ?)",
    ).run(d.wing, d.room, d.content, d.source_file ?? null, "seed");
  }
  db.close();

  // Binary segment file large enough to span multiple chunks, plus an empty file.
  writeFileSync(join(s.archive, "seg-01", "vectors.bin"), randomBytes(260_000));
  writeFileSync(join(s.archive, "seg-01", "empty.idx"), "");

  // Side files beside the archive: knowledge_graph.sqlite3 and config.json (with an extra key).
  const kg = new Database(
    join(s.userHome, ".mempalace", "knowledge_graph.sqlite3"),
  );
  kg.run("CREATE TABLE edges (src TEXT, dst TEXT, rel TEXT)");
  kg.run("INSERT INTO edges VALUES ('p1', 'ss1', 'contains')");
  kg.close();
  writeFileSync(
    join(s.userHome, ".mempalace", "config.json"),
    JSON.stringify({
      palace_path: s.archive,
      embedding_model: "all-MiniLM-L6-v2",
    }),
  );

  const mo = {
    home: s.userHome,
    fleetHome: s.fleetHome,
    platform: s.platform,
    env: {},
  };
  designate(s.name, mo);
  adopt(mo);
  await memoryAgentOp(s.memAgent, "ma-hub-start", { port: String(s.port) });
}

function migOpts(
  from: MaSector,
  others: MaSector[],
  extra: Partial<Parameters<typeof runMigrate>[1]> = {},
) {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    o: {
      out: (l: string) => void out.push(l),
      err: (l: string) => void err.push(l),
      home: from.userHome,
      env: { FLEET_HOME: from.fleetHome, PATH: "" },
      self: { name: from.name, agent: from.agent },
      endpoint: async (n: string) =>
        others.find((s) => s.name === n)?.ep ?? null,
      fleetNames: others.map((s) => s.name),
      chunkBytes: 80_000,
      ...extra,
    } as Parameters<typeof runMigrate>[1],
  };
}

async function memStatusJson(s: MaSector) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runMemoryCommand(["status", "--json"], {
    home: s.userHome,
    fleetHome: s.fleetHome,
    platform: s.platform,
    env: { FLEET_HOME: s.fleetHome },
    out: (l) => void out.push(l),
    err: (l) => void err.push(l),
  });
  expect(code).toBe(0);
  expect(err).toEqual([]);
  return JSON.parse(out[0] as string);
}

function remoteOpts(s: MaSector) {
  return {
    home: s.userHome,
    fleetHome: s.fleetHome,
    platform: s.platform,
    env: { FLEET_HOME: s.fleetHome },
    backend: s.secrets,
    openTunnel: s.openTunnel,
  };
}

// ---------------------------------------------------------------------------
// Step 1: transfer estimate, archive open & repair, source paths

describe("archive open check, repair and 32 GiB transfer estimate", () => {
  test("estimates 32 GiB transfer duration from observed throughput", () => {
    // 100 MiB in 2s = 50 MiB/s -> 32 GiB (32768 MiB) takes ~655s (10m 55s).
    const est = estimateTransfer(100 * 1024 * 1024, 2000, REAL_ARCHIVE_BYTES);
    expect(est.mb_per_second).toBe(50);
    expect(est.estimated_seconds).toBe(655);
    expect(est.human).toBe("10m 55s");
  });

  test("detects foreign and missing source paths so mempalace sync is not run prematurely", () => {
    const dir = join(base, "src-paths-archive");
    mkdirSync(dir, { recursive: true });
    const existing = join(dir, "real.md");
    writeFileSync(existing, "hi\n");
    const db = new Database(join(dir, "chroma.sqlite3"));
    db.run(
      "CREATE TABLE drawers (id INTEGER PRIMARY KEY, wing TEXT, room TEXT, content TEXT, source_file TEXT)",
    );
    db.query("INSERT INTO drawers VALUES (1, 'w', 'r', 'a', ?)").run(
      "D:\\projects\\repo\\doc.md",
    );
    db.query("INSERT INTO drawers VALUES (2, 'w', 'r', 'b', ?)").run(existing);
    db.close();

    const macReport = inspectArchiveSourcePaths(dir, { platform: "darwin" });
    expect(macReport.total).toBe(2);
    expect(macReport.existing).toBe(1);
    expect(macReport.missing).toEqual(["D:\\projects\\repo\\doc.md"]);
    expect(macReport.safe_to_sync).toBe(false);
  });

  test("if the copied archive index does not open on the destination, mempalace repair rebuilds it", async () => {
    const ports = new Map<string, number>();
    const win = await makeSector("windows", "win32", "windows", ports);
    const mac = await makeSector("macos", "darwin", "windows", ports);
    await seedArchive(win, [
      { wing: "fc-p1", room: "fc-p1-ss1", content: "index repair entry" },
    ]);
    // Plant a broken-index marker in the archive; it gets copied to macOS where verify fails
    // and triggers `mempalace repair`.
    writeFileSync(join(win.archive, ".index-needs-repair"), "broken\n");

    const r = migOpts(win, [mac]);
    const code = await runMigrate(
      ["memory-alpha", "--to", "macos", "--json"],
      r.o,
    );
    expect(r.err).toEqual([]);
    expect(code).toBe(0);
    const body = JSON.parse(r.out[r.out.length - 1] as string);
    expect(body.repaired).toBe(true);
    expect(mac.repairedCount).toBe(1);
    expect(
      verifyArchiveOpens(mac.archive, join(mac.userHome, ".mempalace")).ok,
    ).toBe(true);
    // Search and write both work on the repaired archive on macOS.
    const found = (await searchMemory("index repair", remoteOpts(mac))) as {
      results: { text: string }[];
    };
    expect(found.results.map((x) => x.text)).toEqual(["index repair entry"]);
    const wrote = await fileEntry(
      { wing: "fc-p1", room: "fc-p1-ss1", content: "written after repair" },
      remoteOpts(mac),
    );
    expect(wrote.filed).toBe(true);
    const sitrep = (await subspaceSitrep(remoteOpts(mac))) as {
      total_drawers: number;
    };
    expect(sitrep.total_drawers).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// Dry-run and pre-move refusals

describe("dry-run and destination checks", () => {
  test("--dry-run prints the steps and changes nothing; refuses bad destinations and --copy", async () => {
    const ports = new Map<string, number>();
    const win = await makeSector("windows", "win32", "windows", ports);
    const mac = await makeSector("macos", "darwin", "windows", ports);
    await seedArchive(win, [
      { wing: "w", room: "r", content: "untouched by dry run" },
    ]);

    const dry = migOpts(win, [mac]);
    expect(
      await runMigrate(["memory-alpha", "--to", "macos", "--dry-run"], dry.o),
    ).toBe(0);
    const text = dry.out.join("\n");
    expect(text).toContain("nothing is changed");
    expect(text).toContain("hold filing");
    expect(text).toContain("mempalace repair");
    expect(text).toContain("mempalace sync");
    expect(existsSync(mac.archive)).toBe(false);
    expect(readAnyMigration(win.fleetHome)).toBeNull();
    expect(readFilingHold(remoteOpts(win))).toBeNull();

    // Missing mempalace program
    const noProg = await makeSector("noprog", "darwin", "windows", ports, {
      version: null,
    });
    const r1 = migOpts(win, [noProg]);
    expect(await runMigrate(["memory-alpha", "--to", "noprog"], r1.o)).toBe(1);
    expect(r1.err.join("\n")).toContain("does not have the mempalace program");

    // Older mempalace version
    const older = await makeSector("older", "darwin", "windows", ports, {
      version: "1.9.0",
    });
    const r2 = migOpts(win, [older]);
    expect(
      await runMigrate(["memory-alpha", "--to", "older", "--dry-run"], r2.o),
    ).toBe(1);
    expect(r2.err.join("\n")).toContain("older than");

    // Too little disk
    const small = await makeSector("small", "darwin", "windows", ports, {
      free: 1024,
    });
    const r3 = migOpts(win, [small]);
    expect(await runMigrate(["memory-alpha", "--to", "small"], r3.o)).toBe(1);
    expect(r3.err.join("\n")).toContain("free");

    // --copy is refused for Memory Alpha (only one global archive/hub)
    const r4 = migOpts(win, [mac]);
    expect(
      await runMigrate(["memory-alpha", "--copy", "--to", "macos"], r4.o),
    ).toBe(1);
    expect(r4.err.join("\n")).toContain("StarFleet Command only");
  });
});

// ---------------------------------------------------------------------------
// Acceptance test: Windows -> macOS -> Windows, filing while moving, undo, finish

describe("Windows to macOS, move back, --undo, --finish, and sync safety", () => {
  test("move Windows -> macOS and back: both fleets name new Sector, same count, before+during entries found, and --undo restores first Sector", async () => {
    const ports = new Map<string, number>();
    const win = await makeSector("windows", "win32", "windows", ports);
    const mac = await makeSector("macos", "darwin", "windows", ports);
    await seedArchive(win, [
      {
        wing: "fleetcommand-p1",
        room: "fleetcommand-p1-ss1",
        content: "seeded archive entry",
        source_file: "D:\\work\\fleet\\seeded.md",
      },
    ]);

    // File one entry BEFORE the move through the Windows hub.
    const beforeMove = await fileEntry(
      {
        wing: "fleetcommand-p1",
        room: "fleetcommand-p1-ss1",
        content: "entry filed before the move win-to-mac",
      },
      remoteOpts(win),
    );
    expect(beforeMove.filed).toBe(true);
    expect(countArchiveEntries(win.archive)).toBe(2);

    // Intercept the mac endpoint so that WHILE the move runs (during the copy, after
    // filing is held and the Windows hub is stopped), BOTH fleets file entries!
    let filedDuringMove = false;
    let duringWinResult: Awaited<ReturnType<typeof fileEntry>> | undefined;
    let duringMacResult: Awaited<ReturnType<typeof fileEntry>> | undefined;
    const macWhileMoving: Endpoint = {
      ...mac.ep,
      call: async (op, args, input) => {
        if (op === "ma-recv-chunk" && !filedDuringMove) {
          filedDuringMove = true;
          // Filing hold must be active in both fleets right now.
          expect(readFilingHold(remoteOpts(win))).not.toBeNull();
          expect(readFilingHold(remoteOpts(mac))).not.toBeNull();
          duringWinResult = await fileEntry(
            {
              wing: "fleetcommand-p1",
              room: "fleetcommand-p1-ss1",
              content: "entry filed while move ran (from windows)",
            },
            remoteOpts(win),
          );
          duringMacResult = await fileEntry(
            {
              wing: "fleetcommand-p1",
              room: "fleetcommand-p1-ss1",
              content: "entry filed while move ran (from macos)",
            },
            remoteOpts(mac),
          );
        }
        return mac.ep.call(op, args, input);
      },
    };

    const r1 = migOpts(win, [mac], {
      endpoint: async (n) => (n === "macos" ? macWhileMoving : null),
      fleetNames: ["macos"],
    });
    const code1 = await runMigrate(
      ["memory-alpha", "--to", "macos", "--json"],
      r1.o,
    );
    expect(r1.err).toEqual([]);
    expect(code1).toBe(0);
    const body1 = JSON.parse(r1.out[r1.out.length - 1] as string);
    expect(body1.switched.sort()).toEqual(["macos", "windows"]);
    expect(body1.entry_count).toBe(2); // copied archive had the exact 2 pre-move entries
    expect(body1.flushed_total).toBe(2); // both entries filed while moving were flushed
    expect(body1.sync_ran).toBe(false);
    expect(body1.sync_blocked).toBe(true);
    expect(body1.source_paths.missing).toBe(1);
    expect(body1.copy.estimate_32gb.estimated_seconds).toBeGreaterThan(0);

    // Entries filed during the move queued cleanly rather than hitting the stopped hub.
    expect(duringWinResult?.filed).toBe(false);
    expect(duringMacResult?.filed).toBe(false);
    // After the move, queues are empty and filing holds are released.
    expect(readQueue(remoteOpts(win))).toEqual([]);
    expect(readQueue(remoteOpts(mac))).toEqual([]);
    expect(readFilingHold(remoteOpts(win))).toBeNull();
    expect(readFilingHold(remoteOpts(mac))).toBeNull();

    // MemPalace's own config.json in macOS names the macOS archive path and preserved other keys.
    expect(
      readMemPalaceSettings({
        home: mac.userHome,
        fleetHome: mac.fleetHome,
        platform: mac.platform,
        env: {},
      }).archivePath,
    ).toBe(mac.archive);
    expect(
      JSON.parse(
        readFileSync(join(mac.userHome, ".mempalace", "config.json"), "utf8"),
      ).embedding_model,
    ).toBe("all-MiniLM-L6-v2");
    // Side file knowledge_graph.sqlite3 copied beside the archive.
    expect(
      existsSync(join(mac.userHome, ".mempalace", "knowledge_graph.sqlite3")),
    ).toBe(true);
    // Binary segment file matches byte-for-byte.
    expect(hashFile(join(mac.archive, "seg-01", "vectors.bin"))).toBe(
      hashFile(join(win.archive, "seg-01", "vectors.bin")),
    );
    // Bearer token transferred without appearing in migrate.json or settings.json.
    expect(
      await readSecret("memory-alpha-token", {
        backend: mac.secrets,
        home: mac.userHome,
        fleetHome: mac.fleetHome,
      }),
    ).toBe(HUB_TOKEN);
    for (const f of [
      join(win.fleetHome, "migrate.json"),
      join(win.fleetHome, "settings.json"),
      join(mac.fleetHome, "settings.json"),
    ]) {
      expect(readFileSync(f, "utf8")).not.toContain(HUB_TOKEN);
    }

    // `fleetctl memory status --json` names "macos" in BOTH fleets, with the same entry count.
    const stWin1 = await memStatusJson(win);
    const stMac1 = await memStatusJson(mac);
    expect(stWin1.designated_sector).toBe("macos");
    expect(stMac1.designated_sector).toBe("macos");
    expect(stMac1.hub.reachable).toBe(true);
    expect(stMac1.archive.entry_count).toBe(4);
    expect(stMac1.sync_blocked).toBe(true);

    // Sitrep from BOTH fleets reports the same count of entries (4).
    const sitWin1 = (await subspaceSitrep(remoteOpts(win))) as {
      total_drawers: number;
    };
    const sitMac1 = (await subspaceSitrep(remoteOpts(mac))) as {
      total_drawers: number;
    };
    expect(sitWin1.total_drawers).toBe(4);
    expect(sitMac1.total_drawers).toBe(4);

    // Search from BOTH fleets finds the entry filed BEFORE the move AND the entry filed WHILE it ran.
    for (const sec of [win, mac]) {
      const pre = (await searchMemory(
        "before the move win-to-mac",
        remoteOpts(sec),
      )) as { results: { text: string }[] };
      expect(pre.results.length).toBe(1);
      const mid = (await searchMemory("while move ran", remoteOpts(sec))) as {
        results: { text: string }[];
      };
      expect(mid.results.length).toBe(2);
    }

    // Source copy on Windows is untouched and its hub is stopped.
    expect(await win.memAgent.hub?.health()).toBe(false);
    expect(countArchiveEntries(win.archive)).toBe(2);

    // --check-sources reports missing paths and keeps sync blocked until --approve.
    const chk = migOpts(win, [mac]);
    expect(
      await runMigrate(["memory-alpha", "--check-sources", "--json"], chk.o),
    ).toBe(0);
    const chkBody = JSON.parse(chk.out[0] as string);
    expect(chkBody.sync_blocked).toBe(true);
    expect(chkBody.missing).toEqual(["D:\\work\\fleet\\seeded.md"]);
    const appr = migOpts(win, [mac]);
    expect(
      await runMigrate(
        ["memory-alpha", "--check-sources", "--approve", "--json"],
        appr.o,
      ),
    ).toBe(0);
    expect(JSON.parse(appr.out[0] as string).sync_blocked).toBe(false);
    expect((await memStatusJson(mac)).sync_blocked).toBeUndefined();

    // -----------------------------------------------------------------------
    // Move BACK: macOS -> Windows (with an entry before and an entry while moving back!)
    const beforeBack = await fileEntry(
      {
        wing: "fleetcommand-p1",
        room: "fleetcommand-p1-ss1",
        content: "entry filed before move back mac-to-win",
      },
      remoteOpts(mac),
    );
    expect(beforeBack.filed).toBe(true);
    expect(countArchiveEntries(mac.archive)).toBe(5);

    let filedDuringBack = false;
    const winWhileBack: Endpoint = {
      ...win.ep,
      call: async (op, args, input) => {
        if (op === "ma-recv-chunk" && !filedDuringBack) {
          filedDuringBack = true;
          const q = await fileEntry(
            {
              wing: "fleetcommand-p1",
              room: "fleetcommand-p1-ss1",
              content: "entry filed while move back ran",
            },
            remoteOpts(mac),
          );
          expect(q.filed).toBe(false);
        }
        return win.ep.call(op, args, input);
      },
    };

    const r2 = migOpts(mac, [win], {
      endpoint: async (n) => (n === "windows" ? winWhileBack : null),
      fleetNames: ["windows"],
    });
    const code2 = await runMigrate(
      ["memory-alpha", "--to", "windows", "--json"],
      r2.o,
    );
    expect(r2.err).toEqual([]);
    expect(code2).toBe(0);
    const body2 = JSON.parse(r2.out[r2.out.length - 1] as string);
    expect(body2.entry_count).toBe(5);
    expect(body2.flushed_total).toBe(1);

    // Earlier Windows archive was set aside (never deleted).
    expect(
      readdirSync(dirname(win.archive)).some((n) =>
        n.startsWith("palace.pre-migrate-"),
      ),
    ).toBe(true);

    // `fleetctl memory status --json` names "windows" in BOTH fleets, same count (6).
    const stWin2 = await memStatusJson(win);
    const stMac2 = await memStatusJson(mac);
    expect(stWin2.designated_sector).toBe("windows");
    expect(stMac2.designated_sector).toBe("windows");
    expect(stWin2.hub.reachable).toBe(true);
    expect(stWin2.archive.entry_count).toBe(6);
    expect(await mac.memAgent.hub?.health()).toBe(false);

    for (const sec of [win, mac]) {
      const sit = (await subspaceSitrep(remoteOpts(sec))) as {
        total_drawers: number;
      };
      expect(sit.total_drawers).toBe(6);
      const pre = (await searchMemory(
        "before move back mac-to-win",
        remoteOpts(sec),
      )) as { results: { text: string }[] };
      expect(pre.results.length).toBe(1);
      const mid = (await searchMemory(
        "while move back ran",
        remoteOpts(sec),
      )) as { results: { text: string }[] };
      expect(mid.results.length).toBe(1);
    }

    // -----------------------------------------------------------------------
    // `--undo` after the move back (macOS -> Windows) restores macOS!
    const u = migOpts(mac, [win]);
    expect(await runMigrate(["--undo", "--json"], u.o)).toBe(0);
    const uBody = JSON.parse(u.out[0] as string);
    expect(uBody).toMatchObject({
      undone: true,
      service: "memory-alpha",
      restored: "macos",
      stopped: "windows",
    });
    expect((await memStatusJson(win)).designated_sector).toBe("macos");
    expect((await memStatusJson(mac)).designated_sector).toBe("macos");
    expect(await mac.memAgent.hub?.health()).toBe(true);
    expect(await win.memAgent.hub?.health()).toBe(false);
    expect(
      ((await subspaceSitrep(remoteOpts(mac))) as { total_drawers: number })
        .total_drawers,
    ).toBe(5);
    // A second --undo is refused.
    expect(await runMigrate(["--undo"], migOpts(mac, [win]).o)).toBe(1);
  });

  test("--finish refuses without a backup newer than the move, asks when one exists, and removes only the source", async () => {
    const ports = new Map<string, number>();
    const win = await makeSector("windows", "win32", "windows", ports);
    const mac = await makeSector("macos", "darwin", "windows", ports);
    await seedArchive(win, [
      { wing: "w", room: "r", content: "finish test entry" },
    ]);

    // Move Windows -> macOS.
    const mv = migOpts(win, [mac]);
    expect(await runMigrate(["memory-alpha", "--to", "macos"], mv.o)).toBe(0);
    expect(existsSync(win.archive)).toBe(true);

    // Without any backup newer than the move, even --yes is refused!
    const noBak = migOpts(win, [mac]);
    expect(await runMigrate(["--finish", "--yes"], noBak.o)).toBe(1);
    expect(noBak.err.join("\n")).toContain("no backup of Memory Alpha newer");
    expect(existsSync(win.archive)).toBe(true);

    // An OLD backup (older than the move) is also refused!
    const oldTime = Date.now() - 60_000;
    await runBackup(folderTarget(win.backupDir, "windows"), {
      home: mac.userHome,
      fleetHome: mac.fleetHome,
      platform: mac.platform,
      env: {},
      now: () => oldTime,
    });
    const oldBak = migOpts(win, [mac]);
    expect(await runMigrate(["--finish", "--yes"], oldBak.o)).toBe(1);
    expect(oldBak.err.join("\n")).toContain("no backup of Memory Alpha newer");
    expect(existsSync(win.archive)).toBe(true);

    // Now make a backup NEWER than the move (to windows' backup folder).
    const newerTime = Date.now() + 5_000;
    await runBackup(folderTarget(win.backupDir, "windows"), {
      home: mac.userHome,
      fleetHome: mac.fleetHome,
      platform: mac.platform,
      env: {},
      now: () => newerTime,
    });

    // Asking and getting No removes nothing.
    const declined = migOpts(win, [mac], { confirm: async () => false });
    expect(await runMigrate(["--finish"], declined.o)).toBe(1);
    expect(existsSync(win.archive)).toBe(true);

    // Asking and getting Yes removes the old Windows archive, leaves macOS untouched, and disables --undo.
    const accepted = migOpts(win, [mac], { confirm: async () => true });
    expect(await runMigrate(["--finish", "--json"], accepted.o)).toBe(0);
    expect(existsSync(win.archive)).toBe(false);
    expect(countArchiveEntries(mac.archive)).toBe(1);
    expect(
      (readAnyMigration(win.fleetHome) as MemoryMigrationState).phase,
    ).toBe("finished");
    expect(await runMigrate(["--undo"], migOpts(win, [mac]).o)).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Resumable copy, damaged copy, unreachable fleet, and remote exec through herdr-core

describe("resumable copy, damaged copy, unreachable fleet and remote exec", () => {
  test("a copy cut short mid-file resumes from partial bytes on the next run", async () => {
    const ports = new Map<string, number>();
    const win = await makeSector("windows", "win32", "windows", ports);
    const mac = await makeSector("macos", "darwin", "windows", ports);
    await seedArchive(win, [
      { wing: "w", room: "r", content: "resume test entry" },
    ]);

    // Cut the link on the 2nd chunk of vectors.bin!
    const cutEp: Endpoint = {
      ...mac.ep,
      call: async (op, args, input) => {
        if (
          op === "ma-recv-chunk" &&
          args?.rel === "palace/seg-01/vectors.bin" &&
          Number(args.offset) > 0
        ) {
          throw new Error("link dropped mid-file");
        }
        return mac.ep.call(op, args, input);
      },
    };

    const first = migOpts(win, [mac], {
      endpoint: async (n) => (n === "macos" ? cutEp : null),
      fleetNames: ["macos"],
    });
    // Task P10.SS1.SH1.T236: `await expect(p).rejects.toThrow()` here crashed Bun 1.4.2 on Windows
    // in about half the runs (a segfault on the main thread and a worker, a hang now and then), which
    // stopped every landing; a plain try/catch never did in a dozen runs.
    let thrown = "";
    try {
      await runMigrate(["memory-alpha", "--to", "macos"], first.o);
    } catch (e) {
      thrown = e instanceof Error ? e.message : String(e);
    }
    expect(thrown).toContain("link dropped mid-file");

    // Partial staging dir was preserved, Windows hub was restarted, filing hold was released.
    expect(existsSync(`${mac.archive}.migrate-incoming`)).toBe(true);
    expect(await win.memAgent.hub?.health()).toBe(true);
    expect(readFilingHold(remoteOpts(win))).toBeNull();

    // Second run resumes from partial bytes without re-sending offset 0 of vectors.bin!
    const offsets: number[] = [];
    const trackEp: Endpoint = {
      ...mac.ep,
      call: async (op, args, input) => {
        if (
          op === "ma-recv-chunk" &&
          args?.rel === "palace/seg-01/vectors.bin"
        ) {
          offsets.push(Number(args.offset));
        }
        return mac.ep.call(op, args, input);
      },
    };
    const second = migOpts(win, [mac], {
      endpoint: async (n) => (n === "macos" ? trackEp : null),
      fleetNames: ["macos"],
    });
    expect(
      await runMigrate(["memory-alpha", "--to", "macos", "--json"], second.o),
    ).toBe(0);
    const body = JSON.parse(second.out[second.out.length - 1] as string);
    expect(body.copy.resumed_files).toBe(1);
    expect(body.copy.skipped_files).toBeGreaterThanOrEqual(1);
    expect(offsets).not.toContain(0);
    expect(offsets[0]).toBe(80_000);
    expect(hashFile(join(mac.archive, "seg-01", "vectors.bin"))).toBe(
      hashFile(join(win.archive, "seg-01", "vectors.bin")),
    );
    expect(existsSync(`${mac.archive}.migrate-incoming`)).toBe(false);
  });

  test("a damaged copy stops the move, restores source hub, and switches nothing", async () => {
    const ports = new Map<string, number>();
    const win = await makeSector("windows", "win32", "windows", ports);
    const mac = await makeSector("macos", "darwin", "windows", ports);
    await seedArchive(win, [
      { wing: "w", room: "r", content: "integrity check entry" },
    ]);

    // Corrupt staging after chunking (so receiveChunk passes, then manifest comparison catches it).
    const badEp: Endpoint = {
      ...mac.ep,
      call: async (op, args, input) => {
        if (op === "ma-manifest" && args?.staging === "1") {
          const m = (await mac.ep.call(op, args, input)) as {
            entry_count: number;
          };
          return { ...m, entry_count: 999 };
        }
        return mac.ep.call(op, args, input);
      },
    };
    const r = migOpts(win, [mac], {
      endpoint: async (n) => (n === "macos" ? badEp : null),
      fleetNames: ["macos"],
    });
    expect(await runMigrate(["memory-alpha", "--to", "macos"], r.o)).toBe(1);
    expect(r.err.join("\n")).toContain("does not match");
    expect((await memStatusJson(win)).designated_sector).toBe("windows");
    expect((await memStatusJson(mac)).designated_sector).toBe("windows");
    expect(await win.memAgent.hub?.health()).toBe(true);
    expect(existsSync(mac.archive)).toBe(false);
    expect(existsSync(`${mac.archive}.migrate-incoming`)).toBe(false);
    expect(readFilingHold(remoteOpts(win))).toBeNull();
  });

  test("names an unreachable fleet and still switches reachable ones", async () => {
    const ports = new Map<string, number>();
    const win = await makeSector("windows", "win32", "windows", ports);
    const mac = await makeSector("macos", "darwin", "windows", ports);
    await seedArchive(win, [{ wing: "w", room: "r", content: "reach test" }]);

    const r = migOpts(win, [mac], {
      endpoint: async (n) => (n === "macos" ? mac.ep : null),
      fleetNames: ["macos", "linux-box"],
    });
    expect(await runMigrate(["memory-alpha", "--to", "macos"], r.o)).toBe(0);
    expect(r.err.join("\n")).toContain("linux-box");
    expect(
      (readAnyMigration(win.fleetHome) as MemoryMigrationState).unreachable.map(
        (u) => u.name,
      ),
    ).toEqual(["linux-box"]);
  });

  test("the steps run on another Sector through herdr-core machine.exec with no secret in argv", async () => {
    const ports = new Map<string, number>();
    const win = await makeSector("windows", "win32", "windows", ports);
    const mac = await makeSector("macos", "darwin", "windows", ports);
    await seedArchive(win, [
      { wing: "w", room: "r", content: "moved over herdr-core exec" },
    ]);

    const calls: string[][] = [];
    const client = {
      call: async (method: string, p: Record<string, unknown>) => {
        expect(method).toBe("machine.exec");
        const argv = p.argv as string[];
        calls.push(argv);
        const out: string[] = [];
        const err: string[] = [];
        const input =
          p.input === undefined
            ? Buffer.alloc(0)
            : Buffer.from(p.input as string, "base64");
        const code = await runMigrate(argv.slice(2), {
          out: (l) => void out.push(l),
          err: (l) => void err.push(l),
          home: mac.userHome,
          env: { FLEET_HOME: mac.fleetHome, PATH: "" },
          self: { name: "macos", agent: mac.agent },
          stdin: async () => input,
        });
        const b64 = (text: string) => Buffer.from(text).toString("base64");
        return {
          code,
          signal: null,
          ms: 1,
          stdout: b64(out.join("\n")),
          stderr: b64(err.join("\n")),
          timed_out: false,
          truncated: false,
        };
      },
    };
    const remote = remoteEndpoint(client as never, "macos");
    const r = migOpts(win, [], {
      endpoint: async (n) => (n === "macos" ? remote : null),
      fleetNames: ["macos"],
    });
    expect(await runMigrate(["memory-alpha", "--to", "macos"], r.o)).toBe(0);
    expect(r.err).toEqual([]);
    expect(
      calls.every((c) => c.slice(0, 3).join(" ") === "fleetctl migrate agent"),
    ).toBe(true);
    // Secret bearer token never appears in any argument list.
    expect(JSON.stringify(calls)).not.toContain(HUB_TOKEN);
    expect((await memStatusJson(mac)).designated_sector).toBe("macos");
    expect((await memStatusJson(win)).designated_sector).toBe("macos");
    const found = (await searchMemory("herdr-core exec", remoteOpts(mac))) as {
      results: { text: string }[];
    };
    expect(found.results.length).toBe(1);
  });
});
