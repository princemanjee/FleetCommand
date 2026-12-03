// Plan task 87: Memory Alpha. A sample archive in a temporary folder and a fake hub on a local
// port stand in for the real ones; nothing here touches the real archive or hub.
// The same command in PowerShell and zsh: bun test test/memory-alpha.test.ts
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commission } from "../src/commission.ts";
import { main } from "../src/cli.ts";
import { planPath } from "../src/plan-store.ts";
import {
  HcCoreNotRunningError,
  type HcSession,
} from "../src/herdr/transport.ts";
import { runMemoryCommand } from "../src/memory-cli.ts";
import {
  adopt,
  claimWriter,
  designate,
  hubArgv,
  isDesignatedHere,
  localSector,
  readMemPalaceSettings,
  releaseWriter,
  startHub,
} from "../src/memory-alpha.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-ma-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const fleetHome = join(base, "fleet-home");
const home = join(base, "user");
const archive = join(base, "palace");
mkdirSync(archive, { recursive: true });
mkdirSync(join(home, ".mempalace"), { recursive: true });
writeFileSync(join(archive, "chroma.sqlite3"), "sample");
writeFileSync(join(home, ".mempalace", "knowledge_graph.sqlite3"), "sample");
writeFileSync(
  join(home, ".mempalace", "config.json"),
  JSON.stringify({ palace_path: archive }),
);

const repo = join(base, "ships");
mkdirSync(repo);
spawnSync("git", ["init", "-q"], { cwd: repo });
commission(repo, { fleetHome });
copyFileSync(
  join(import.meta.dir, "fixtures", "plan-sample.json"),
  planPath(repo),
);

const here = localSector({ fleetHome });
const opts = { fleetHome, home, env: {} as Record<string, string | undefined> };

function hub(): Promise<{ server: Server; url: string }> {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      res.statusCode = req.url === "/healthz" ? 200 : 401;
      res.end("{}");
    });
    server.listen(0, "127.0.0.1", () => {
      const a = server.address() as { port: number };
      resolve({ server, url: `http://127.0.0.1:${a.port}` });
    });
  });
}

describe("Memory Alpha", () => {
  test("MemPalace's own settings name the archive", () => {
    expect(readMemPalaceSettings(opts)).toMatchObject({
      archivePath: archive,
      source: "settings",
    });
    expect(
      readMemPalaceSettings({
        ...opts,
        env: { MEMPALACE_PALACE_PATH: join(base, "other") },
      }).source,
    ).toBe("env");
  });

  test("adopt records the archive and side files, and refuses a missing archive", async () => {
    await designate(here, opts);
    const r = adopt(opts);
    expect(r.archive_path).toBe(archive);
    expect(r.side_files.length).toBe(3);
    expect(() => adopt({ ...opts, archivePath: join(base, "nope") })).toThrow(
      "not adopted",
    );
    expect(existsSync(join(archive, "chroma.sqlite3"))).toBe(true);
  });

  test("status names the Sector, archive, one hub, and Star Sectors with Decks", async () => {
    const h = await hub();
    try {
      const fake = await startHub(async () => ({ address: "t9" }), {
        ...opts,
        port: Number(h.url.split(":")[2]),
      });
      expect(fake.terminal).toBe("t9");
      const out: string[] = [];
      const prev = process.env.FLEET_HOME;
      process.env.FLEET_HOME = fleetHome;
      try {
        // `fleetctl memory status` reads the real fleet home variable.
        await main(["memory", "status", "--json"], (l) => out.push(l));
      } finally {
        if (prev === undefined) delete process.env.FLEET_HOME;
        else process.env.FLEET_HOME = prev;
      }
      const st = JSON.parse(out.join("\n"));
      expect(st.designated_sector).toBe(here);
      expect(st.archive.path).toBe(archive);
      expect(st.hub.count).toBe(1);
      expect(st.hub.address).toBe(`http://127.0.0.1:${h.url.split(":")[2]}`);
      expect(st.hub.reachable).toBe(true);
      expect(st.star_sectors[0].name).toBe("ships-p1");
      expect(st.star_sectors[0].decks[0].name).toBe("ships-p1-ss1");
    } finally {
      h.server.close();
    }
  });

  test("a second hub and any other writer are refused; a non-designated Sector refuses all", async () => {
    await expect(
      startHub(async () => ({ address: "t10" }), opts),
    ).rejects.toThrow("already has its one writer");
    expect(() => claimWriter("miner", opts)).toThrow("one writing process");
    releaseWriter(opts);
    await designate(here === "windows" ? "macos" : "windows", opts);
    expect(() => claimWriter("hub", opts)).toThrow("written only on the");
    await designate(here, opts);
  });

  test("hub argv is loopback with idle shutdown off", () => {
    const a = hubArgv(8765);
    expect(a).toContain("127.0.0.1");
    expect(a.join(" ")).toContain("--idle-timeout 0");
  });

  test.skipIf(process.env.MEMORY_ALPHA_LIVE_HEALTH === undefined)(
    "the real hub answers /healthz (read-only)",
    async () => {
      const r = await fetch(`${process.env.MEMORY_ALPHA_LIVE_HEALTH}/healthz`);
      expect(r.ok).toBe(true);
    },
  );
});

describe("designate refuses an option-looking word", () => {
  test("--bogus is not stored as the designated Sector", async () => {
    const home = mkdtempSync(join(tmpdir(), "fc-des-"));
    try {
      await expect(designate("--bogus", { fleetHome: home })).rejects.toThrow(
        /unknown option: --bogus/,
      );
      expect(existsSync(join(home, "settings.json"))).toBe(false);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

// B25r: `memory designate nosuchsector` stored any word. A name that is not `windows` or
// `macos` must be in the core's machine list; a core that is not running cannot be asked.
describe("designate checks the Sector against the machine list", () => {
  function fakeCore(machines: string[]) {
    return async (): Promise<HcSession> => ({
      request: (m, p) => {
        if (m === "hello") return Promise.resolve({ generation: 1 });
        if (m === "machine.list")
          return Promise.resolve({
            machines: machines.map((name) => ({ name })),
          });
        throw new Error(`unexpected ${m}`);
      },
      close: () => {},
    });
  }

  test("a name the core does not know is refused and not stored", async () => {
    const home = mkdtempSync(join(tmpdir(), "fc-des-"));
    try {
      await expect(
        designate("nosuchsector", {
          fleetHome: home,
          connect: fakeCore(["windows", "macos"]),
        }),
      ).rejects.toThrow(
        "not a known Sector: nosuchsector; the core knows: windows, macos",
      );
      expect(existsSync(join(home, "settings.json"))).toBe(false);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("a name the core knows is stored", async () => {
    const home = mkdtempSync(join(tmpdir(), "fc-des-"));
    try {
      await designate("win-box", {
        fleetHome: home,
        connect: fakeCore(["windows", "macos", "win-box"]),
      });
      const s = JSON.parse(readFileSync(join(home, "settings.json"), "utf8"));
      expect(s.memory_alpha_sector).toBe("win-box");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("windows and macos are stored without asking a core", async () => {
    const home = mkdtempSync(join(tmpdir(), "fc-des-"));
    try {
      await designate("windows", {
        fleetHome: home,
        connect: () => {
          throw new Error("the core is not needed for windows or macos");
        },
      });
      const s = JSON.parse(readFileSync(join(home, "settings.json"), "utf8"));
      expect(s.memory_alpha_sector).toBe("windows");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("without a core a name outside windows and macos is refused", async () => {
    const home = mkdtempSync(join(tmpdir(), "fc-des-"));
    try {
      await expect(
        designate("win-box", {
          fleetHome: home,
          connect: async () => {
            throw new HcCoreNotRunningError("none");
          },
        }),
      ).rejects.toThrow("no core is running to check the machine list");
      expect(existsSync(join(home, "settings.json"))).toBe(false);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("the command line refuses an unknown Sector and stores a known one", async () => {
    const home = mkdtempSync(join(tmpdir(), "fc-des-"));
    try {
      const out: string[] = [];
      const err: string[] = [];
      const io = {
        out: (l: string) => out.push(l),
        err: (l: string) => err.push(l),
        fleetHome: home,
        connect: fakeCore(["windows", "macos"]),
      };
      const failed = await runMemoryCommand(["designate", "nosuchsector"], io);
      expect(failed).toBe(1);
      expect(out).toEqual([]);
      expect(err.join("\n")).toBe(
        "fleetctl memory: not a known Sector: nosuchsector; the core knows: windows, macos",
      );
      expect(await runMemoryCommand(["designate", "windows"], io)).toBe(0);
      expect(out.join("\n")).toContain("designated Sector: windows");
      const s = JSON.parse(readFileSync(join(home, "settings.json"), "utf8"));
      expect(s.memory_alpha_sector).toBe("windows");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

// G2 of the Linux parity inventory (ADR 0003): on a system with no built-in Sector, localSector was
// null, designate(null) crashed and isDesignatedHere was never true.
describe("Memory Alpha on a Linux Sector", () => {
  const noCore = async (): Promise<HcSession> => {
    throw new HcCoreNotRunningError("none");
  };

  test("this machine has a Sector name, and designating it needs no core", async () => {
    const home = mkdtempSync(join(tmpdir(), "fc-lin-"));
    try {
      writeFileSync(
        join(home, "settings.json"),
        JSON.stringify({ schema_version: 1, fleet_name: "fc-ubuntu" }),
      );
      const o = {
        fleetHome: home,
        platform: "linux" as const,
        connect: noCore,
      };
      expect(localSector(o)).toBe("fc-ubuntu");
      expect(isDesignatedHere(o)).toBe(false);
      await designate(localSector(o), o);
      expect(isDesignatedHere(o)).toBe(true);
      const s = JSON.parse(readFileSync(join(home, "settings.json"), "utf8"));
      expect(s.memory_alpha_sector).toBe("fc-ubuntu");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("the sector setting names it, and a paired Sector is stored without a core", async () => {
    const home = mkdtempSync(join(tmpdir(), "fc-lin-"));
    try {
      writeFileSync(
        join(home, "settings.json"),
        JSON.stringify({
          schema_version: 1,
          fleet_name: "box",
          sector: "fc-fedora",
          paired_sectors: ["fc-fedora", "fc-rocky"],
        }),
      );
      const o = {
        fleetHome: home,
        platform: "linux" as const,
        connect: noCore,
      };
      expect(localSector(o)).toBe("fc-fedora");
      await designate("fc-rocky", o);
      expect(isDesignatedHere(o)).toBe(false);
      await expect(designate("fc-arch", o)).rejects.toThrow(
        "no core is running to check the machine list",
      );
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
