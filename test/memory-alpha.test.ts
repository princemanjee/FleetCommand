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
  adopt,
  claimWriter,
  designate,
  hubArgv,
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

const here = localSector() as string;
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

  test("adopt records the archive and side files, and refuses a missing archive", () => {
    designate(here, opts);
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
    designate(here === "windows" ? "macos" : "windows", opts);
    expect(() => claimWriter("hub", opts)).toThrow("written only on the");
    designate(here, opts);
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
  test("--bogus is not stored as the designated Sector", () => {
    const home = mkdtempSync(join(tmpdir(), "fc-des-"));
    try {
      expect(() => designate("--bogus", { fleetHome: home })).toThrow(
        /unknown option: --bogus/,
      );
      expect(existsSync(join(home, "settings.json"))).toBe(false);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
