// Task P10.SS1.SH1.T189: a done report from a build Task whose branch changes no files is refused, the
// refusal is recorded against the route and model the Task ran on, and the Director sends no new build
// Task to that route until the owner turns it back on.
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
import { parseCharter } from "../src/charter.ts";
import { main } from "../src/cli.ts";
import { type MachineState, planStarts } from "../src/director.ts";
import {
  countRefusal,
  EMPTY_DONE_KIND,
  readRefusedRoutes,
  refusedFor,
  routeKey,
  turnRouteOn,
} from "../src/empty-done.ts";
import { appendEvent, parseLedgerLine } from "../src/ledger.ts";
import { REPORT_KIND, ReportError, report } from "../src/report.ts";
import { proveBerth } from "./berth-work.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-empty-done-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const gitEnv = { ...process.env, GIT_CONFIG_COUNT: "0" };
function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: gitEnv });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

let n = 0;
/** A spacedock on `main` with one Task berth, `cmd-<task>` on `fleet/cmd/<task>`, and its own fleet home. */
function sample(task = "P1.SS1.SH1.T1") {
  const root = join(base, `space${n}`);
  mkdirSync(root);
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.email", "t@example.invalid");
  git(root, "config", "user.name", "t");
  writeFileSync(join(root, "a.txt"), "a\n");
  git(root, "add", "a.txt");
  git(root, "commit", "-q", "-m", "init");
  const berth = join(root, ".fleet", "spacedock", `cmd-${task}`);
  mkdirSync(join(root, ".fleet", "spacedock"), { recursive: true });
  git(root, "worktree", "add", "-q", "-b", `fleet/cmd/${task}`, berth);
  const fleetHome = join(base, `home${n}`);
  mkdirSync(fleetHome);
  const mirror = join(base, `mirror${n++}`);
  return {
    root,
    berth,
    task,
    fleetHome,
    mirror,
    o: {
      cwd: berth,
      mirrorDir: mirror,
      fleetHome,
      push: false,
      transcripts: null,
      heredocScan: null,
      pane: null,
    },
  } as const;
}

function ledger(root: string) {
  const file = join(root, ".fleet", "ledger", "events.jsonl");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      const r = parseLedgerLine(l);
      if (!r.ok) throw new Error(r.reason);
      return r.record;
    });
}

async function dispatched(
  s: ReturnType<typeof sample>,
  data: Record<string, unknown>,
): Promise<void> {
  await appendEvent(
    s.root,
    { kind: "ship.dispatch", data: { task: s.task, ...data } },
    { mirrorDir: s.mirror },
  );
}

async function refusal(p: Promise<unknown>): Promise<ReportError> {
  try {
    await p;
  } catch (e) {
    if (e instanceof ReportError) return e;
    throw e;
  }
  throw new Error("the done report was not refused");
}

describe("a done report from a build Task with no file changes", () => {
  test("is refused with a plain reason when the branch has no commits", async () => {
    const s = sample();
    const e = await refusal(report({ state: "done", line: "built it" }, s.o));
    expect(e.message).toContain("no file changes");
    expect(e.message).toContain("main");
    const recs = ledger(s.root);
    expect(recs.some((r) => r.kind === REPORT_KIND)).toBe(false);
    const refused = recs.filter((r) => r.kind === EMPTY_DONE_KIND);
    expect(refused).toHaveLength(1);
    expect(refused[0]?.data?.task).toBe(s.task);
  });

  test("other Tasks' work merged from origin does not count, with this machine's main behind", async () => {
    const s = sample();
    const origin = `${s.root}-origin.git`;
    git(base, "init", "-q", "--bare", "-b", "main", origin);
    git(s.root, "remote", "add", "origin", origin);
    git(s.root, "push", "-q", "origin", "main");
    git(s.root, "fetch", "-q", "origin");
    const other = `${s.root}-other`;
    git(base, "clone", "-q", origin, other);
    writeFileSync(join(other, "theirs.txt"), "x\n");
    git(other, "add", "theirs.txt");
    git(
      other,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.invalid",
      "commit",
      "-q",
      "-m",
      "another Task",
    );
    git(other, "push", "-q", "origin", "main");
    // By its path, so neither main nor origin/main moves here.
    git(s.berth, "pull", "-q", "--no-rebase", "--no-edit", origin, "main");
    const e = await refusal(report({ state: "done", line: "built it" }, s.o));
    expect(e.message).toContain("no file changes");
    expect(e.message).toContain("origin/main");
  });

  test("a branch that only changes plan.json is refused too", async () => {
    const s = sample();
    mkdirSync(join(s.berth, ".fleet", "ledger"), { recursive: true });
    writeFileSync(join(s.berth, ".fleet", "ledger", "plan.json"), "{}\n");
    git(s.berth, "add", "-f", ".fleet/ledger/plan.json");
    git(s.berth, "commit", "-q", "-m", "plan only");
    const e = await refusal(report({ state: "done", line: "x" }, s.o));
    expect(e.message).toContain("plan.json");
  });

  test("uncommitted work does not count, and the reason says to commit it", async () => {
    const s = sample();
    writeFileSync(join(s.berth, "b.txt"), "b\n");
    const e = await refusal(report({ state: "done", line: "x" }, s.o));
    expect(e.message).toContain("uncommitted");
  });

  test("a branch with a committed file change is accepted", async () => {
    const s = sample();
    writeFileSync(join(s.berth, "b.txt"), "b\n");
    git(s.berth, "add", "b.txt");
    git(s.berth, "commit", "-q", "-m", "work");
    const r = await report(
      { state: "done", line: "built it", proof: await proveBerth(s.berth) },
      s.o,
    );
    expect(r.record.kind).toBe(REPORT_KIND);
    expect(ledger(s.root).some((x) => x.kind === EMPTY_DONE_KIND)).toBe(false);
  });

  test("a scout Task may finish with no file changes", async () => {
    const s = sample();
    await dispatched(s, {
      kind: "scout",
      class: "opencode",
      model: "omniroute/local-coder",
    });
    const r = await report({ state: "done", line: "answered" }, s.o);
    expect(r.record.kind).toBe(REPORT_KIND);
    expect(readRefusedRoutes(s.fleetHome)).toEqual([]);
  });

  test("other states are never refused", async () => {
    const s = sample();
    const r = await report({ state: "failed", line: "could not" }, s.o);
    expect(r.record.kind).toBe(REPORT_KIND);
  });

  test("the refusal is recorded against the route and model, and the route is turned off for build work", async () => {
    const s = sample();
    await dispatched(s, {
      kind: "build",
      class: "opencode",
      model: "omniroute/local-coder",
      route: "omniroute",
    });
    await refusal(report({ state: "done", line: "x" }, s.o));
    const rec = ledger(s.root).find((r) => r.kind === EMPTY_DONE_KIND);
    expect(rec?.data?.class).toBe("opencode");
    expect(rec?.data?.model).toBe("omniroute/local-coder");
    expect(rec?.data?.route).toBe("opencode:omniroute/local-coder");
    await refusal(report({ state: "done", line: "again" }, s.o));
    const routes = readRefusedRoutes(s.fleetHome);
    expect(routes).toHaveLength(1);
    expect(routes[0]).toMatchObject({
      key: "opencode:omniroute/local-coder",
      class: "opencode",
      model: "omniroute/local-coder",
      refusals: 2,
      off: true,
    });
    expect(routes[0]?.last?.task).toBe(s.task);
  });
});

describe("the Director and a refused route", () => {
  const CHARTER =
    'schema_version = 1\n[director]\nstart = true\nclasses = ["claude-code"]\nfallback = "opencode"\nfallback_model = "omniroute/local-coder"\n[director.caps]\n"claude-code" = 5\n[[director.machines]]\nname = "mac"\nmin_cloud = 5\nmin_local = 3\n';
  const parsed = parseCharter(CHARTER).director;
  if (parsed === undefined) throw new Error("no [director]");
  const def = parsed;
  const mac = (cloud: number): MachineState => ({
    def: def.machines[0] as MachineState["def"],
    running: { cloud, local: 0 },
  });
  const task = {
    spacedock: "s",
    root: "/r",
    id: "T9",
    title: "t",
    priority: "high",
  };
  const off = [
    {
      key: "opencode:omniroute/local-coder",
      class: "opencode",
      model: "omniroute/local-coder",
      refusals: 1,
      off: true,
    },
  ];

  test("a build Task that would go to the refused route gets none", () => {
    const r = planStarts({
      def,
      machines: [mac(5)], // the cloud route is full, so only the local route is left
      classTotals: { "claude-code": 5 },
      tasks: [task],
      login: () => undefined,
      refusedRoutes: off,
    });
    expect(r.starts).toEqual([]);
    expect(r.skips[0]?.why).toContain("opencode:omniroute/local-coder");
    expect(r.skips[0]?.why).toContain("empty done");
  });

  test("without the refusal the same Task goes to the local route", () => {
    const r = planStarts({
      def,
      machines: [mac(5)],
      classTotals: { "claude-code": 5 },
      tasks: [task],
      login: () => undefined,
    });
    expect(r.starts[0]?.class).toBe("opencode");
  });

  test("a route turned back on is not refused", () => {
    expect(
      refusedFor(
        [{ ...off[0], off: false } as (typeof off)[0]],
        "opencode",
        "omniroute/local-coder",
      ),
    ).toBeUndefined();
    expect(refusedFor(off, "opencode", "omniroute/local-coder")?.key).toBe(
      routeKey("opencode", "omniroute/local-coder"),
    );
    expect(refusedFor(off, "opencode", "other-model")).toBeUndefined();
    expect(refusedFor(off, "claude-code", undefined)).toBeUndefined();
  });
});

describe("a whole Director pass on a stand-in fleet", () => {
  test("a refused route gets no new build Task until the owner turns it back on", async () => {
    const { makeStandinFleet } = await import("../scripts/director-standin.ts");
    const fleet = await makeStandinFleet({ tasks: 20, scouts: true });
    try {
      countRefusal(
        fleet.fleetHome,
        { class: "opencode", model: "omniroute/qwen3-coder" },
        { task: "T0", spacedock: "standin", at: "2026-12-20T00:00:00Z" },
      );
      const off = await fleet.pass();
      expect(off.started.length).toBeGreaterThan(0);
      expect(off.started.every((s) => s.class !== "opencode")).toBe(true);
      expect(off.skips.some((s) => s.why.includes("empty done"))).toBe(true);
      turnRouteOn(fleet.fleetHome, "opencode:omniroute/qwen3-coder");
      await fleet.pass();
      expect(fleet.starts.some((s) => s.start.class === "opencode")).toBe(true);
    } finally {
      fleet.cleanup();
    }
  });
});

describe("the commands", () => {
  function cli(args: string[], fleetHome: string, cwd?: string) {
    const out: string[] = [];
    const err: string[] = [];
    const prevHome = process.env.FLEET_HOME;
    const prevCwd = process.cwd();
    process.env.FLEET_HOME = fleetHome;
    if (cwd !== undefined) process.chdir(cwd);
    return Promise.resolve(
      main(
        args,
        (l: string) => out.push(l),
        (l: string) => err.push(l),
      ),
    ).then(
      (code) => {
        process.env.FLEET_HOME = prevHome;
        process.chdir(prevCwd);
        return { code, out: out.join("\n"), err: err.join("\n") };
      },
      (e) => {
        process.env.FLEET_HOME = prevHome;
        process.chdir(prevCwd);
        throw e;
      },
    );
  }

  test("director show lists a refused route, and director route on turns it back on", async () => {
    const s = sample();
    writeFileSync(
      join(s.fleetHome, "ops.toml"),
      'schema_version = 1\n[director]\nstart = true\nclasses = ["claude-code"]\n[director.caps]\n"claude-code" = 5\n[[director.machines]]\nname = "mac"\nmin_cloud = 5\nmin_local = 3\n',
    );
    await dispatched(s, {
      kind: "build",
      class: "opencode",
      model: "omniroute/local-coder",
    });
    await refusal(report({ state: "done", line: "x" }, s.o));
    const file = join(s.fleetHome, "ops.toml");
    const shown = await cli(["director", "show", "--file", file], s.fleetHome);
    expect(shown.code).toBe(0);
    expect(shown.out).toContain(
      "route opencode:omniroute/local-coder: off for build work",
    );
    expect(shown.out).toContain("1 empty done report");
    const json = await cli(
      ["director", "show", "--file", file, "--json"],
      s.fleetHome,
    );
    expect(JSON.parse(json.out).refused_routes[0].key).toBe(
      "opencode:omniroute/local-coder",
    );
    const on = await cli(
      ["director", "route", "on", "opencode:omniroute/local-coder"],
      s.fleetHome,
    );
    expect(on.code).toBe(0);
    expect(readRefusedRoutes(s.fleetHome)[0]?.off).toBe(false);
    const again = await cli(["director", "show", "--file", file], s.fleetHome);
    expect(again.out).toContain("route opencode:omniroute/local-coder: on");
    const bad = await cli(["director", "route", "on", "nope"], s.fleetHome);
    expect(bad.code).toBe(1);
    expect(bad.err).toContain("no refused route");
  });

  test("turnRouteOn on an unknown key throws", () => {
    const s = sample();
    expect(() => turnRouteOn(s.fleetHome, "x:y")).toThrow();
  });
});
