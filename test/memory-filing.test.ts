// Plan task 89: reports and decisions are filed in Memory Alpha. A fake hub on a local port
// stands in for the real one (it keeps entries in memory and answers search by phrase); nothing
// here touches a real archive. The same command in PowerShell and zsh:
//   bun test test/memory-filing.test.ts
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getBerth } from "../src/berth.ts";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { answerHold, holdTask, runHoldCommand } from "../src/hold.ts";
import { designate, localSector, startHub } from "../src/memory-alpha.ts";
import {
  decisionEntry,
  fileDecision,
  fileTaskReport,
  placeFor,
  reportFiler,
  searchStarSector,
} from "../src/memory-filing.ts";
import { importPlan, type Plan, readPlan } from "../src/plan-store.ts";
import { report } from "../src/report.ts";
import { teardownTask } from "../src/teardown.ts";
import { commitGateWork } from "../dev/gate-work.ts";
import { proveBerth } from "./berth-work.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-fil-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const fleetHome = join(base, "fleet-home");
const home = join(base, "user");
mkdirSync(home);
const PLAN = JSON.parse(
  readFileSync(join(import.meta.dir, "fixtures", "plan-sample.json"), "utf8"),
) as Plan;
const TASK = "P1.SS1.SH2.T1";
const o = { fleetHome, home, env: {} as Record<string, string | undefined> };

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

interface Drawer {
  wing: string;
  room: string;
  content: string;
}
const drawers: Drawer[] = [];
let calls = 0;

function fakeHub(): Promise<{ server: Server; url: string }> {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      if (req.url === "/healthz") {
        res.end("{}");
        return;
      }
      let body = "";
      req.on("data", (c) => {
        body += c;
      });
      req.on("end", () => {
        calls++;
        const rpc = JSON.parse(body);
        const a = rpc.params.arguments;
        let text = "";
        if (rpc.params.name === "mempalace_add_drawer") {
          drawers.push({ wing: a.wing, room: a.room, content: a.content });
          text = "ok";
        } else {
          text = drawers
            .filter((d) => d.wing === a.wing && d.content.includes(a.query))
            .map((d) => `[${d.room}] ${d.content}`)
            .join("\n---\n");
        }
        res.setHeader("content-type", "application/json");
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: rpc.id,
            result: { content: [{ type: "text", text }] },
          }),
        );
      });
    });
    server.listen(0, "127.0.0.1", () => {
      const a = server.address() as { port: number };
      resolve({ server, url: `http://127.0.0.1:${a.port}` });
    });
  });
}

let n = 0;
async function sampleRepo(): Promise<string> {
  const dir = join(base, `ships${n++}`);
  mkdirSync(dir);
  git(dir, "init", "-q");
  git(dir, "config", "user.email", "t@example.invalid");
  git(dir, "config", "user.name", "t");
  writeFileSync(join(dir, "a.txt"), "a\n");
  writeFileSync(join(dir, ".gitignore"), ".fleet/\n");
  git(dir, "add", "a.txt", ".gitignore");
  git(dir, "commit", "-q", "-m", "init");
  commission(dir, { fleetHome });
  await importPlan(dir, JSON.stringify(PLAN), { home });
  return dir;
}

describe("where an entry goes", () => {
  test("Star Sector from the Planet, Deck from the Space Station, general Deck as fallback", () => {
    expect(placeFor("ships", PLAN, TASK)).toEqual({
      starSector: "ships-p1",
      deck: "ships-p1-ss1",
      fallback: false,
    });
    // the Planet itself has no Space Station above it
    expect(placeFor("ships", PLAN, "P1")).toEqual({
      starSector: "ships-p1",
      deck: "ships-p1-general",
      fallback: true,
    });
    expect(placeFor("ships", undefined, "X9")).toMatchObject({
      starSector: "ships-general",
      fallback: true,
    });
  });
});

describe("filing", () => {
  test("a finished Task's report is found by a search of its Star Sector after teardown, once", async () => {
    const hub = await fakeHub();
    try {
      const repo = await sampleRepo();
      await designate(localSector(o), o);
      await startHub(async () => ({ address: "t1" }), {
        ...o,
        port: Number(hub.url.split(":")[2]),
      });
      const { berth } = getBerth(repo, TASK, { home });
      commitGateWork(berth.path, TASK);
      await report(
        {
          state: "done",
          line: "the zebra crossing now answers",
          proof: await proveBerth(berth.path),
        },
        { cwd: berth.path, home, mirrorDir: null },
      );
      const core = {
        call: (async (m: string) =>
          m === "terminal.list"
            ? { terminals: [], hidden_finished: 0, machines: [] }
            : {}) as never,
      };
      git(berth.path, "status", "--short");
      const r = await teardownTask(
        core,
        { task: TASK, repo },
        {
          home,
          ledger: { home, mirrorDir: null },
          fileReport: reportFiler({ ...o }),
        },
      );
      expect(r.action).toBe("torn_down");
      expect(r.warnings).toEqual([]);
      const sd = (await import("../src/memory-filing.ts")).spacedockNameOf(
        repo,
        o,
      );
      const star = `${sd}-p1`;
      const hit = await searchStarSector(star, "zebra crossing", o);
      expect(hit).toContain("zebra crossing now answers");
      expect(hit).toContain("Captain's Log");
      expect(hit).toContain(`[${sd}-p1-ss1]`);
      // the same report again is stored once
      const kept = JSON.parse(
        readFileSync(join(repo, ".fleet", "reports", `${TASK}.json`), "utf8"),
      );
      expect(
        await fileTaskReport(repo, TASK, kept.reports, {
          ...o,
          plan: readPlan(repo, { home }),
        }),
      ).toBe("already");
      expect(drawers.filter((d) => d.content.includes("zebra")).length).toBe(1);
      // other Star Sectors do not hold it
      expect(await searchStarSector("elsewhere", "zebra", o)).toBe("");

      // an answered decision is an Engineering Spec with its date
      const held = await holdTask(
        repo,
        {
          origin: "P1.SS1.SH2.T2",
          prompt: "Which colour?",
          options: ["blue", "red"],
          reasons: "blue is calmer",
        },
        { home },
      );
      {
        const item = await answerHold(
          repo,
          { id: held.id, option: "blue", words: "blue it is, quokka" },
          { home },
        );
        const plan = readPlan(repo, { home }) as Plan;
        expect(await fileDecision(repo, plan, item.id, o)).toBe("filed");
        const spec = await searchStarSector(star, "quokka", o);
        expect(spec).toContain("Engineering Spec");
        expect(spec).toContain(
          `Answered on: ${new Date().toISOString().slice(0, 10)}`,
        );
        expect(spec).toContain(`[${sd}-p1-ss1]`);
      }
    } finally {
      hub.server.close();
    }
  });

  test("with no hub recorded nothing is sent and nothing fails", async () => {
    const before = calls;
    const repo = await sampleRepo();
    const r = await fileTaskReport(
      repo,
      TASK,
      [{ ts: new Date().toISOString(), state: "done", line: "x" }],
      { fleetHome: join(base, "empty-home"), home },
    );
    expect(r).toBe("skipped");
    expect(calls).toBe(before);
  });

  test("a hub that cannot be reached is an error the caller can turn into a warning", async () => {
    // the first test's hub is recorded in the settings and is shut down by now
    const repo = await sampleRepo();
    await expect(
      fileTaskReport(
        repo,
        TASK,
        [{ ts: new Date().toISOString(), state: "done", line: "x" }],
        { ...o, timeoutMs: 2000 },
      ),
    ).rejects.toThrow("did not answer");
  });
});

describe("the commands", () => {
  test("fleetctl hold answer files the decision; fleetctl memory search finds it", async () => {
    const hub = await fakeHub();
    const prev = process.env.FLEET_HOME;
    process.env.FLEET_HOME = fleetHome;
    try {
      const repo = await sampleRepo();
      // point the recorded hub at this test's fake
      const { writeFleetSettings, readFleetSettings } = await import(
        "../src/fleet-home.ts"
      );
      const s = readFleetSettings(fleetHome) as unknown as Record<
        string,
        unknown
      >;
      writeFleetSettings(fleetHome, {
        ...s,
        memory_alpha: {
          ...(s.memory_alpha as object),
          hub: { address: hub.url },
        },
      } as never);
      const errs: string[] = [];
      const outs: string[] = [];
      const hc = {
        out: (l: string) => outs.push(l),
        err: (l: string) => errs.push(l),
        cwd: repo,
        home,
      };
      expect(
        await runHoldCommand(
          [
            "P1.SS1.SH2.T2",
            "--prompt",
            "Pick a fruit?",
            "--option",
            "fig",
            "--option",
            "plum",
            "--reasons",
            "fig keeps",
          ],
          hc,
        ),
      ).toBe(0);
      const id = (outs.at(-1) as string)
        .split(" ")[1]
        ?.replace(":", "") as string;
      expect(
        await runHoldCommand(
          ["answer", id, "--option", "1", "--words", "fig, wombat"],
          hc,
        ),
      ).toBe(0);
      expect(errs).toEqual([]);
      const found: string[] = [];
      const sd = (await import("../src/memory-filing.ts")).spacedockNameOf(
        repo,
        o,
      );
      expect(
        await main(["memory", "search", `${sd}-p1`, "wombat"], (l) =>
          found.push(l),
        ),
      ).toBe(0);
      expect(found.join("\n")).toContain("Engineering Spec");
    } finally {
      if (prev === undefined) delete process.env.FLEET_HOME;
      else process.env.FLEET_HOME = prev;
      hub.server.close();
    }
  });
});

describe("a filed decision says who answered (task P10.SS1.SH1.T134)", () => {
  const place = { sector: "s", deck: "d" } as never;
  const hold = {
    prompt: "Q?",
    reasons: "r",
    options: [{ text: "A", recommended: true, reason: "r" }] as never,
  };
  const at = "2026-12-18T13:00:00.000Z";
  test("the First Mate's answer is not worded as the Fleet Admiral's", () => {
    const e = decisionEntry(place, "T1.D1", hold, {
      option: "A",
      words: "A",
      at,
      by: "first-mate",
    });
    expect(e.body).toContain("Answered by: the First Mate");
    expect(e.body).toContain("The First Mate's words: A");
    expect(e.body).not.toContain("Fleet Admiral");
  });
  test("the Fleet Admiral's answer says so", () => {
    const e = decisionEntry(place, "T1.D1", hold, {
      option: "A",
      words: "A",
      at,
      by: "fleet-admiral",
    });
    expect(e.body).toContain("Answered by: the Fleet Admiral");
    expect(e.body).toContain("The Fleet Admiral's words: A");
  });
});
