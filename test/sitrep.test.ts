// Plan task 88: the Subspace Sitrep in briefs. A fake hub on a local port answers the
// wake-up; nothing here touches a real archive or hub. The same command in PowerShell and
// zsh: bun test test/sitrep.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runBriefCommand } from "../src/brief.ts";
import { commission } from "../src/commission.ts";
import { ledgerPath } from "../src/ledger.ts";
import { planPath } from "../src/plan-store.ts";
import { writeFleetSettings, defaultFleetSettings } from "../src/fleet-home.ts";
import {
  estimateTokens,
  insertSitrep,
  SITREP_BEGIN,
  SITREP_END,
  SITREP_EVENT,
} from "../src/sitrep.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-sitrep-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const fleetHome = join(base, "fleet-home");
const repo = join(base, "ships");
mkdirSync(repo);
spawnSync("git", ["init", "-q"], { cwd: repo });
commission(repo, { fleetHome });
copyFileSync(
  join(import.meta.dir, "fixtures", "plan-sample.json"),
  planPath(repo),
);

const SITREP = "Wake-up: the fleet is building.\nLine two.\n";

function hub(): Promise<{ close: () => void; url: string; wings: string[] }> {
  const wings: string[] = [];
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => {
        body += c;
      });
      req.on("end", () => {
        if (req.url === "/wake-up" && req.method === "POST") {
          wings.push((JSON.parse(body) as { wing: string }).wing);
          res.setHeader("content-type", "text/plain");
          res.end(SITREP);
        } else {
          res.statusCode = 404;
          res.end();
        }
      });
    });
    server.listen(0, "127.0.0.1", () => {
      const a = server.address() as { port: number };
      resolve({
        close: () => server.close(),
        url: `http://127.0.0.1:${a.port}`,
        wings,
      });
    });
  });
}

async function render(): Promise<{
  code: number;
  out: string[];
  err: string[];
}> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runBriefCommand(
    ["render", "--task", "P1.SS1.SH2.T1", "--root", repo],
    {
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      home: join(base, "user"),
      fleetHome,
      ledger: { mirrorDir: null },
    },
  );
  return { code, out, err };
}

describe("Subspace Sitrep", () => {
  test("estimate is a quarter of the characters, rounded up", () => {
    expect(estimateTokens("abcde")).toBe(2);
  });

  test("the block sits after the brief's title", () => {
    const t = insertSitrep("Title\n\nTask\n", "hello\r\n");
    expect(t).toBe(`Title\n\n${SITREP_BEGIN}\nhello\n${SITREP_END}\n\nTask\n`);
  });

  test("without a hub the brief has no block and says nothing", async () => {
    const r = await render();
    expect(r.code).toBe(0);
    expect(r.out.join("\n")).not.toContain(SITREP_BEGIN);
    expect(r.err).toEqual([]);
  });

  test("a rendered brief holds the Sitrep and the ledger holds its estimate", async () => {
    const h = await hub();
    try {
      writeFleetSettings(fleetHome, {
        ...defaultFleetSettings(),
        memory_alpha: { hub: { address: h.url } },
      });
      const r = await render();
      expect(r.code).toBe(0);
      const text = r.out.join("\n");
      expect(text).toContain(
        `${SITREP_BEGIN}\nWake-up: the fleet is building.\nLine two.\n${SITREP_END}`,
      );
      expect(text.indexOf(SITREP_BEGIN)).toBeLessThan(text.indexOf("Rules"));
      expect(h.wings.length).toBe(1);
      const lines = readFileSync(ledgerPath(repo), "utf8")
        .trim()
        .split("\n")
        .map(
          (l) =>
            JSON.parse(l) as { kind: string; data: Record<string, unknown> },
        );
      const rec = lines.filter((l) => l.kind === SITREP_EVENT).at(-1);
      expect(rec?.data.tokens_estimate).toBe(estimateTokens(SITREP));
      expect(rec?.data.task).toBe("P1.SS1.SH2.T1");
      expect(rec?.data.star_sector).toBe(h.wings[0]);
    } finally {
      h.close();
    }
  });

  test("an unreachable hub leaves the brief without a block and says why", async () => {
    writeFleetSettings(fleetHome, {
      ...defaultFleetSettings(),
      memory_alpha: { hub: { address: "http://127.0.0.1:9" } },
    });
    const r = await render();
    expect(r.code).toBe(0);
    expect(r.out.join("\n")).not.toContain(SITREP_BEGIN);
    expect(r.err.join("\n")).toContain("no Subspace Sitrep");
  });
});
