import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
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
import { main } from "../src/cli.ts";
import { unknownOptions } from "../src/decision-options.ts";
import { parseLedgerLine } from "../src/ledger.ts";
import { createPaneReporter } from "../src/pane-report.ts";
import {
  REPORT_KIND,
  REPORT_STATES,
  ReportError,
  report,
  validateReport,
} from "../src/report.ts";
import { fakeHerdr } from "./fake-herdr.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-report-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const gitEnv: Record<string, string | undefined> = {
  ...process.env,
  GIT_CONFIG_COUNT: "0",
};

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: gitEnv });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

let n = 0;
/** A spacedock with one Commander berth under `.fleet/spacedock/`. */
function sample(): { root: string; berth: string; mirror: string } {
  const root = join(base, `space${n}`);
  mkdirSync(root);
  git(root, "init", "-q");
  git(root, "config", "user.email", "t@example.invalid");
  git(root, "config", "user.name", "t");
  writeFileSync(join(root, "a.txt"), "a\n");
  git(root, "add", "a.txt");
  git(root, "commit", "-q", "-m", "init");
  const berth = join(root, ".fleet", "spacedock", `commander-${n}`);
  mkdirSync(join(root, ".fleet", "spacedock"), { recursive: true });
  git(root, "worktree", "add", "-q", "-b", `berth-${n}`, berth);
  return { root, berth, mirror: join(base, `mirror${n++}`) };
}

function ledger(root: string) {
  const file = join(root, ".fleet", "ledger", "events.jsonl");
  if (!existsSync(file)) return [];
  const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
  return lines.map((l) => {
    const r = parseLedgerLine(l);
    if (!r.ok) throw new Error(`invalid ledger line: ${r.reason}`);
    return r.record;
  });
}

describe("report", () => {
  for (const state of REPORT_STATES) {
    test(`${state} from a berth appends exactly one valid record`, async () => {
      const s = sample();
      const r = await report(
        { state, line: `a ${state} line` },
        { cwd: s.berth, mirrorDir: s.mirror },
      );
      const recs = ledger(s.root);
      expect(recs).toHaveLength(1);
      expect(recs[0]?.kind).toBe(REPORT_KIND);
      expect(recs[0]?.id).toBe(r.record.id);
      expect(recs[0]?.actor).toBe(`commander-${n - 1}`);
      expect(recs[0]?.data).toEqual({
        // Stored as a marked question, which every version counts as open.
        state: state === "unknown" ? "needs-decision" : state,
        line: `a ${state} line`,
        // It always asks with its three fixed options (task P29.SS2.SH1.T1).
        ...(state === "unknown"
          ? { unknown: true, options: unknownOptions(), multi: false }
          : {}),
      });
      expect(r.mirrored).toBe(true);
      expect(ledger(s.berth)).toEqual([]); // nothing written in the berth itself
    });
  }

  test("a keyed open record and its resolving record", async () => {
    const s = sample();
    const o = { cwd: s.berth, mirrorDir: s.mirror };
    await report(
      { state: "needs-decision", line: "A or B?", key: "pick-ab" },
      o,
    );
    await report({ state: "resolved", line: "chose A", key: "pick-ab" }, o);
    const recs = ledger(s.root);
    expect(recs.map((r) => r.data)).toEqual([
      {
        state: "needs-decision",
        line: "A or B?",
        key: "pick-ab",
        status: "open",
      },
      {
        state: "resolved",
        line: "chose A",
        key: "pick-ab",
        status: "resolved",
      },
    ]);
  });

  test("works from the spacedock itself", async () => {
    const s = sample();
    await report(
      { state: "working", line: "x" },
      { cwd: s.root, mirrorDir: s.mirror },
    );
    const recs = ledger(s.root);
    expect(recs).toHaveLength(1);
    expect(recs[0]?.actor).toBeUndefined();
  });

  test("bad input writes nothing", async () => {
    const s = sample();
    const o = { cwd: s.berth, mirrorDir: s.mirror };
    const bad: [string, string, string | undefined][] = [
      ["bogus", "x", undefined],
      ["working", "", undefined],
      ["working", "two\nlines", undefined],
      ["working", "x".repeat(501), undefined],
      ["blocked", "x", "Bad Key"],
      ["resolved", "x", undefined],
    ];
    for (const [state, line, key] of bad)
      await expect(report({ state, line, key }, o)).rejects.toBeInstanceOf(
        ReportError,
      );
    expect(ledger(s.root)).toEqual([]);
  });

  test("outside a git repository fails", async () => {
    const dir = join(base, "plain");
    mkdirSync(dir);
    await expect(
      report({ state: "working", line: "x" }, { cwd: dir, mirrorDir: null }),
    ).rejects.toBeInstanceOf(ReportError);
  });

  test("validateReport accepts every state", () => {
    for (const state of REPORT_STATES)
      expect(() => validateReport({ state, line: "x" })).not.toThrow();
  });

  test.skipIf(process.platform === "win32")(
    "tells herdr's pane the mapped state and line; a pane reporter that fails never fails the report",
    async () => {
      const s = sample();
      const h = fakeHerdr(join(base, `herdr-${n++}`));
      const pane = createPaneReporter(h.env);
      const r = await report(
        { state: "needs-decision", line: "A or B?" },
        { cwd: s.berth, mirrorDir: s.mirror, pane },
      );
      expect(r.record.data).toEqual({
        state: "needs-decision",
        line: "A or B?",
      });
      const reports = h.reports();
      expect(reports).toHaveLength(1);
      const c = reports[0] as string[];
      expect(c.slice(0, 3)).toEqual(["pane", "report-agent", "w1:p2"]);
      expect(c[c.indexOf("--state") + 1]).toBe("blocked");
      expect(c[c.indexOf("--message") + 1]).toBe("A or B?");
      // resolved has no pane state and sends nothing.
      await report(
        { state: "resolved", line: "A", key: "pick" },
        { cwd: s.berth, mirrorDir: s.mirror, pane },
      );
      expect(h.reports()).toHaveLength(1);
      // A herdr without the command: the record still lands, nothing is sent.
      const s2 = sample();
      const h2 = fakeHerdr(join(base, `herdr-${n++}`));
      const pane2 = createPaneReporter({
        ...h2.env,
        FAKE_HERDR_NO_COMMAND: "1",
      });
      const r2 = await report(
        { state: "working", line: "on it" },
        { cwd: s2.berth, mirrorDir: s2.mirror, pane: pane2 },
      );
      expect(r2.record.data).toEqual({ state: "working", line: "on it" });
      expect(ledger(s2.root)).toHaveLength(1);
      expect(h2.reports()).toEqual([]);
    },
  );
});

describe("fleetctl report (command line)", () => {
  const cli = join(import.meta.dir, "..", "src", "cli.ts");
  function runWith(
    cwd: string,
    env: Record<string, string>,
    ...args: string[]
  ) {
    const home = join(base, "home");
    mkdirSync(home, { recursive: true });
    return spawnSync(process.execPath, [cli, ...args], {
      cwd,
      encoding: "utf8",
      env: {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        FLEET_HOME: home,
        ...env,
      },
    });
  }
  function run(cwd: string, ...args: string[]) {
    return runWith(cwd, {}, ...args);
  }

  test("reports from a berth and exits 0", () => {
    const s = sample();
    const r = run(s.berth, "report", "done", "all finished");
    expect(r.status).toBe(0);
    expect(ledger(s.root)).toHaveLength(1);
    const k = run(s.berth, "report", "blocked", "stuck", "--key", "k1");
    expect(k.status).toBe(0);
    expect(ledger(s.root)[1]?.data?.key).toBe("k1");
  });

  test("an unknown state exits non-zero and writes nothing", () => {
    const s = sample();
    const r = run(s.berth, "report", "bogus", "x");
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("unknown state");
    expect(ledger(s.root)).toEqual([]);
  });

  test("wrong argument count exits non-zero", () => {
    const s = sample();
    expect(run(s.berth, "report", "working").status).not.toBe(0);
    expect(run(s.berth, "report", "working", "a", "b").status).not.toBe(0);
    expect(main(["report"])).toBeInstanceOf(Promise);
  });

  test.skipIf(process.platform === "win32")(
    "inside herdr the CLI tells its pane; a herdr without the command prints no error",
    () => {
      const s = sample();
      const h = fakeHerdr(join(base, `herdr-cli-${n++}`));
      const r = runWith(
        s.berth,
        h.env,
        "report",
        "blocked",
        "waiting on the tests",
      );
      expect(r.status).toBe(0);
      expect(r.stderr).toBe("");
      expect(ledger(s.root)).toHaveLength(1);
      const reports = h.reports();
      expect(reports).toHaveLength(1);
      const c = reports[0] as string[];
      expect(c.slice(0, 3)).toEqual(["pane", "report-agent", "w1:p2"]);
      expect(c[c.indexOf("--state") + 1]).toBe("blocked");
      expect(c[c.indexOf("--message") + 1]).toBe("waiting on the tests");

      const s2 = sample();
      const h2 = fakeHerdr(join(base, `herdr-cli-${n++}`));
      const r2 = runWith(
        s2.berth,
        { ...h2.env, FAKE_HERDR_NO_COMMAND: "1" },
        "report",
        "working",
        "still going",
      );
      expect(r2.status).toBe(0);
      expect(r2.stderr).toBe("");
      expect(ledger(s2.root)).toHaveLength(1);
      expect(h2.reports()).toEqual([]);
    },
  );
});
