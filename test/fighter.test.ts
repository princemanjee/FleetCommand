// Plan task 107: Fighters and their Lieutenants. Unit tests cover the file reservations and the
// launch checks against a scripted client and throwaway repositories; the integration test starts
// a private herdr-core (test/private-core.ts), puts a stand-in Commander in a berth, launches two
// Fighters through the real command, and checks `hc get`, the refusal of a reserved file, the
// Lieutenants' reports, the plan store and that no terminal is left. It skips where there is no
// `hc`. The same command on macOS and Windows: bun test --timeout 120000 test/fighter.test.ts
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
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
import {
  CODEX_WINDOWS_REFUSAL,
  findShipClass,
  listAgents,
  type ShipClass,
} from "../src/adapters.ts";
import { loadTemplates, toAgentTemplate } from "../src/agent-templates.ts";
import { getBerth, listBerths } from "../src/berth.ts";
import { commission } from "../src/commission.ts";
import { dispatchTask } from "../src/dispatch.ts";
import { fighterTemplateLines } from "../src/dispatch-template.ts";
import {
  FIGHTER_ACCEPT_EVENT,
  FIGHTER_LAUNCH_EVENT,
  FighterError,
  fighterLabels,
  fighterNameOf,
  filesOfTarget,
  launchFighter,
  renderLieutenantBrief,
} from "../src/fighter.ts";
import { runFighterCommand } from "../src/fighter-cli.ts";
import { defaultFleetSettings, writeFleetSettings } from "../src/fleet-home.ts";
import { createHcClient } from "../src/herdr/client.ts";
import { createTerminalOps } from "../src/herdr/terminal.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { readLedger } from "../src/ledger.ts";
import {
  addItem,
  findItem,
  importPlan,
  type Plan,
  readPlan,
  setItem,
} from "../src/plan-store.ts";
import {
  globMatch,
  globOverlap,
  normalizeGlob,
  ReservationError,
  readReservations,
  release,
  reserve,
} from "../src/reservations.ts";
import { teardownTask } from "../src/teardown.ts";
import { findHc, type PrivateCore, startPrivateCore } from "./private-core.ts";

setDefaultTimeout(120_000);

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-fighter-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const PLAN = JSON.parse(
  readFileSync(join(import.meta.dir, "fixtures", "plan-sample.json"), "utf8"),
) as Plan;
const TASK = "P1.SS1.SH2.T2";
const SHIP = "P1.SS1.SH2";
const TG1 = "P1.SS1.SH2.T2.TG1";
const LEDGER = { home: base, mirrorDir: null };
const OPTS = { home: base };

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

let n = 0;
async function sampleRepo(): Promise<string> {
  const dir = join(base, `repo${n++}`);
  mkdirSync(dir);
  git(dir, "init", "-q");
  git(dir, "config", "user.email", "t@example.invalid");
  git(dir, "config", "user.name", "t");
  writeFileSync(join(dir, "a.txt"), "a\n");
  writeFileSync(join(dir, ".gitignore"), ".fleet/\n");
  git(dir, "add", "a.txt", ".gitignore");
  git(dir, "commit", "-q", "-m", "init");
  commission(dir);
  await importPlan(dir, JSON.stringify(PLAN), OPTS);
  return dir;
}

const statusOf = (repo: string, id: string) =>
  findItem(readPlan(repo, OPTS) as Plan, id).status;
const kindsOf = (repo: string) =>
  readLedger(join(repo, ".fleet", "ledger", "events.jsonl")).records.map(
    (r) => r.kind,
  );

describe("globs", () => {
  test("patterns are stored with forward slashes, lower case, relative", () => {
    expect(normalizeGlob(".\\Src\\A.ts")).toBe("src/a.ts");
    expect(normalizeGlob("/src/**")).toBe("src/**");
    for (const bad of ["", "  ", "C:\\x", "../x", "a/../b", "//host/x"])
      expect(() => normalizeGlob(bad)).toThrow(ReservationError);
  });

  test("matching and overlap", () => {
    expect(globMatch("src/**", "src/a/b.ts")).toBe(true);
    expect(globMatch("src/*.ts", "src/a/b.ts")).toBe(false);
    expect(globMatch("src/a.ts", "SRC\\a.ts")).toBe(true);
    expect(globMatch("src", "src/a.ts")).toBe(true);
    expect(globOverlap("src/a.ts", "src/a.ts")).toBe(true);
    expect(globOverlap("src/**", "src/a.ts")).toBe(true);
    expect(globOverlap("src/a.ts", "src/b.ts")).toBe(false);
    expect(globOverlap("src/a.ts", "docs/**")).toBe(false);
    expect(globOverlap("src/a/**", "src/b/**")).toBe(false);
  });
});

describe("reservations", () => {
  test("exclusive by default, refused on overlap, shared ones coexist, renewal keeps the id", async () => {
    const repo = await sampleRepo();
    const [a] = await reserve(
      repo,
      { owner: "x", patterns: ["src/a.ts"] },
      OPTS,
    );
    expect(a?.exclusive).toBe(true);
    const err = await reserve(
      repo,
      { owner: "y", patterns: ["src/**"], exclusive: false },
      OPTS,
    ).catch((e) => e);
    expect(err).toBeInstanceOf(ReservationError);
    expect(err.kind).toBe("conflict");
    expect(err.conflicts.map((r: { owner: string }) => r.owner)).toEqual(["x"]);
    await reserve(repo, { owner: "y", patterns: ["src/b.ts"] }, OPTS);
    await reserve(
      repo,
      { owner: "s1", patterns: ["docs/**"], exclusive: false },
      OPTS,
    );
    await reserve(
      repo,
      { owner: "s2", patterns: ["docs/x.md"], exclusive: false },
      OPTS,
    );
    const [again] = await reserve(
      repo,
      { owner: "x", patterns: ["SRC/a.ts"], leaseSeconds: 7200 },
      OPTS,
    );
    expect(again?.id).toBe(a?.id);
    expect(readReservations(repo, OPTS)).toHaveLength(4);
    expect(await release(repo, { owner: "x" }, OPTS)).toBe(1);
    expect(readReservations(repo, OPTS).map((r) => r.owner)).not.toContain("x");
  });

  test("a lease that runs out frees the files; a refusal changes nothing", async () => {
    const repo = await sampleRepo();
    let t = Date.parse("2030-01-01T00:00:00Z");
    const o = { home: base, now: () => new Date(t) };
    await reserve(
      repo,
      { owner: "x", patterns: ["a.ts"], leaseSeconds: 60 },
      o,
    );
    t += 59_000;
    expect(
      await reserve(repo, { owner: "y", patterns: ["a.ts", "z.ts"] }, o).catch(
        (e) => e.kind,
      ),
    ).toBe("conflict");
    expect(readReservations(repo, o)).toHaveLength(1);
    t += 2_000;
    expect(readReservations(repo, o)).toEqual([]);
    expect(
      await reserve(repo, { owner: "y", patterns: ["a.ts"] }, o),
    ).toHaveLength(1);
    for (const bad of [0, 1.5, 90_000])
      expect(
        await reserve(
          repo,
          { owner: "y", patterns: ["q"], leaseSeconds: bad },
          o,
        ).catch((e) => e.kind),
      ).toBe("usage");
  });
});

describe("pure helpers", () => {
  test("names, labels and the Files line", () => {
    expect(fighterNameOf(TG1)).toBe("ftr-p1.ss1.sh2.t2.tg1");
    expect(fighterNameOf("x".repeat(80))).toHaveLength(32);
    expect(
      fighterLabels({ target: TG1, task: TASK, ship: SHIP, spacedock: "d" }),
    ).toEqual({
      "fleet.target": TG1,
      "fleet.task": TASK,
      "fleet.ship": SHIP,
      "fleet.spacedock": "d",
      "fleet.role": "fighter",
      "fleet.rank": "lieutenant",
    });
    const item = findItem(PLAN, TG1);
    expect(filesOfTarget(item)).toEqual([]);
    expect(
      filesOfTarget({
        ...item,
        desc: "Do it.\nFiles: src/a.ts, docs/**\nMore",
      }),
    ).toEqual(["src/a.ts", "docs/**"]);
  });

  test("the brief forbids git and sub-agents and says how to report", () => {
    const brief = renderLieutenantBrief({
      plan: PLAN,
      item: findItem(PLAN, TG1),
      task: findItem(PLAN, TASK),
      files: ["src/a.ts"],
      parent: "t7",
    });
    expect(brief).toContain("src/a.ts");
    expect(brief).toContain("Do not run git");
    expect(brief).toContain("Do not start further sub-agents");
    expect(brief).toContain('hc send t7 "');
    expect(brief).not.toMatch(/\r/);
  });
});

const LT: ShipClass = {
  name: "claude-code",
  description: "fake lieutenant",
  program: process.execPath,
  args: [join(import.meta.dir, "fixtures", "fake-lieutenant.mjs")],
  modelFlag: "--model",
  cheapModel: "x",
  trustPrompts: [],
  env: { FLEET_HC: findHc() ?? "hc" },
};
const CMD: ShipClass = {
  ...LT,
  description: "stand-in Commander",
  args: [join(import.meta.dir, "fixtures", "echo-commander.mjs")],
};

function term(over: Partial<Terminal> = {}): Terminal {
  return {
    address: "t1",
    argv: [],
    cols: 200,
    created_ms: 0,
    cwd: "/work",
    labels: {},
    rows: 120,
    screen: "exact",
    state: "live",
    ...over,
  };
}

/** A scripted core: the Commander at t1, and whatever `terminal.run` makes. */
function fakeCore(commander: Terminal) {
  const terminals = new Map<string, Terminal>([[commander.address, commander]]);
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  let next = 2;
  const client = {
    // biome-ignore lint/suspicious/noExplicitAny: a test double for the generic client
    call: (async (method: string, params: any) => {
      calls.push({ method, params });
      switch (method) {
        case "terminal.get": {
          const t = terminals.get(params.terminal);
          if (t === undefined)
            throw new Error(`no terminal ${params.terminal}`);
          return t;
        }
        case "terminal.list":
          return {
            terminals: [...terminals.values()].filter((t) =>
              Object.entries(params?.labels ?? {}).every(
                ([k, v]) => t.labels[k] === v,
              ),
            ),
            hidden_finished: 0,
            machines: [],
          };
        case "terminal.run": {
          const t = term({
            address: `t${next++}`,
            name: params.name,
            cwd: params.cwd,
            labels: params.labels,
            parent: params.parent,
            status: { state: "idle" } as Terminal["status"],
          });
          terminals.set(t.address, t);
          return t;
        }
        case "terminal.read":
          return { text: "" };
        case "terminal.send":
          return { started: true, turn: 0 };
        case "terminal.kill": {
          const t = terminals.get(params.terminal) as Terminal;
          const f = { ...t, state: "finished" as const };
          terminals.set(t.address, f);
          return f;
        }
        case "terminal.rm":
          terminals.delete(params.terminal);
          return { removed: params.terminal };
        default:
          return {};
      }
    }) as never,
  };
  return { client, calls, terminals };
}

const noSleep = { sleep: async () => {}, now: (() => 0) as () => number };

describe("launch checks against a scripted core", () => {
  async function withBerth() {
    const repo = await sampleRepo();
    const core = fakeCore(
      term({
        address: "t1",
        labels: { "fleet.task": TASK, "fleet.role": "commander" },
      }),
    );
    const berth = getBerth(repo, TASK, OPTS).berth;
    return { repo, core, berth };
  }
  const input = (repo: string, over: object = {}) => ({
    target: TG1,
    repo,
    parent: "t1",
    shipClass: LT,
    files: ["src/a.ts"],
    ...over,
  });
  const deps = { home: base, ledger: LEDGER, ...noSleep };

  test("with a rule card the brief carries it and the global instructions are off; with none, neither (task P29.SS5.SH1.T1)", async () => {
    const CARD = [
      "Rule card (Fighter: the owner's standing rules for your level)",
      "  - A made-up rule for a work item agent.",
    ];
    const launch = async (ruleCard: () => string[] | null) => {
      const { repo, core } = await withBerth();
      await launchFighter(core.client, input(repo), { ...deps, ruleCard });
      const run = core.calls.find((c) => c.method === "terminal.run")
        ?.params as Record<string, unknown>;
      const sent = core.calls.find((c) => c.method === "terminal.send")?.params
        .text as string;
      return { argv: run.argv as string[], sent };
    };
    const asked: string[] = [];
    const withCard = await launch(((rank: string) => {
      asked.push(rank);
      return CARD;
    }) as () => string[]);
    expect(asked).toEqual(["fighter"]);
    expect(withCard.sent).toContain(`\n\n${CARD.join("\n")}\n\nRules\n`);
    const at = withCard.argv.indexOf("--setting-sources");
    expect(at).toBeGreaterThan(-1);
    expect(withCard.argv[at + 1]).toBe("project,local");
    expect(
      JSON.parse(
        withCard.argv[withCard.argv.indexOf("--settings") + 1] as string,
      ).claudeMdExcludes,
    ).toHaveLength(2);

    const without = await launch(() => null);
    expect(without.sent).not.toContain("Rule card");
    expect(without.sent).toContain("\n\nRules\n");
    expect(without.sent).not.toContain("\n\n\n");
    expect(without.argv).not.toContain("--setting-sources");
    expect(without.argv).not.toContain("--settings");
  });

  test("the rule card comes from the fleet home the launch is given (task P29.SS5.SH1.T1)", async () => {
    const fleetHome = join(base, `card-home-${Date.now()}`);
    writeFleetSettings(fleetHome, {
      ...defaultFleetSettings("linux"),
      rule_pack: join(import.meta.dir, "fixtures", "rule-pack-sample.md"),
    });
    const { repo, core } = await withBerth();
    await launchFighter(core.client, input(repo), { ...deps, fleetHome });
    const sent = core.calls.find((c) => c.method === "terminal.send")?.params
      .text as string;
    expect(sent).toContain(
      "Rule card (Fighter: the owner's standing rules for your level)",
    );
    expect(sent).toContain(
      "  - Run the try-it steps yourself before you report done.",
    );
    // The card was made in that fleet home, nowhere else.
    expect(existsSync(join(fleetHome, "rule-cards", "fighter.md"))).toBe(true);
    const run = core.calls.find((c) => c.method === "terminal.run")
      ?.params as Record<string, unknown>;
    expect(run.argv as string[]).toContain("--settings");
  });

  test("starts a child of the Commander in its berth with the labels, the brief and the files", async () => {
    const { repo, core, berth } = await withBerth();
    const r = await launchFighter(core.client, input(repo), deps);
    const run = core.calls.find((c) => c.method === "terminal.run")
      ?.params as Record<string, unknown>;
    expect(run.parent).toBe("t1");
    expect(run.no_parent).toBeUndefined();
    expect(run.cwd).toBe(berth.path);
    expect(run.line).toBeUndefined();
    expect(r.labels).toMatchObject({
      "fleet.target": TG1,
      "fleet.task": TASK,
      "fleet.ship": SHIP,
      "fleet.role": "fighter",
      "fleet.rank": "lieutenant",
    });
    expect(r.reservations.map((x) => x.pattern)).toEqual(["src/a.ts"]);
    expect(readReservations(repo, OPTS)).toHaveLength(1);
    expect(statusOf(repo, TG1)).toBe("doing");
    const sent = core.calls.find((c) => c.method === "terminal.send")?.params
      .text as string;
    expect(sent).toContain("Do not run git");
    expect(sent).toContain('hc send t1 "');
    expect(kindsOf(repo)).toContain(FIGHTER_LAUNCH_EVENT);
  });

  test("a reserved file, a second Fighter, no files, a stranger and a non-Target change nothing", async () => {
    const { repo, core } = await withBerth();
    await launchFighter(core.client, input(repo), deps);
    const other = await addItem(
      repo,
      { level: "item", title: "Second", parent: TASK },
      OPTS,
    );
    const attempt = (over: object, target = other.id) =>
      launchFighter(core.client, input(repo, { target, ...over }), deps).catch(
        (e) => e,
      );
    const runs = () =>
      core.calls.filter((c) => c.method === "terminal.run").length;
    expect(runs()).toBe(1);
    const reserved = await attempt({ files: ["src/**"] });
    expect(reserved).toBeInstanceOf(FighterError);
    expect(reserved.kind).toBe("reserved");
    expect((await attempt({}, TG1)).kind).toBe("already_launched");
    expect((await attempt({ files: undefined })).kind).toBe("no_files");
    expect((await attempt({ parent: "t9" })).kind).toBe("no_commander");
    expect((await attempt({}, TASK)).kind).toBe("usage");
    expect((await attempt({ files: ["../x"] })).kind).toBe("usage");
    expect(runs()).toBe(1);
    expect(statusOf(repo, other.id)).toBe("backlog");
    expect(readReservations(repo, OPTS)).toHaveLength(1);
  });

  test("the files of a Target that is done are free again, and another Task's Commander is refused", async () => {
    const { repo, core } = await withBerth();
    await launchFighter(core.client, input(repo), deps);
    const other = await addItem(
      repo,
      { level: "item", title: "Second", parent: TASK },
      OPTS,
    );
    await setItem(repo, TG1, { status: "done" }, OPTS);
    const r = await launchFighter(
      core.client,
      input(repo, { target: other.id }),
      deps,
    );
    expect(r.target).toBe(other.id);
    const stranger = fakeCore(
      term({ address: "t1", labels: { "fleet.task": "P1.SS1.SH2.T1" } }),
    );
    const err = await launchFighter(
      stranger.client,
      input(repo, { target: other.id, files: ["x"] }),
      deps,
    ).catch((e) => e);
    expect(err.kind).toBe("no_commander");
  });

  test("a launch that fails releases the files and leaves the Target alone", async () => {
    const { repo, core } = await withBerth();
    const failing = {
      call: (m: string, p: unknown) =>
        m === "terminal.run"
          ? Promise.reject(new Error("the core refused to run it"))
          : (core.client.call as (m: string, p: unknown) => Promise<unknown>)(
              m,
              p,
            ),
    };
    const err = await launchFighter(failing as never, input(repo), deps).catch(
      (e) => e,
    );
    expect(err.kind).toBe("launch");
    expect(readReservations(repo, OPTS)).toEqual([]);
    expect(statusOf(repo, TG1)).toBe("backlog");
  });

  test.skipIf(process.platform !== "win32")(
    "a Codex sub-agent is not started on Windows, and the sentence says why (task P30.SS1.SH1.T134)",
    async () => {
      const { repo, core } = await withBerth();
      const err = await launchFighter(
        core.client,
        input(repo, { shipClass: findShipClass("codex") }),
        deps,
      ).catch((e) => e);
      expect(err.message).toContain(CODEX_WINDOWS_REFUSAL);
      expect(core.calls.map((c) => c.method)).not.toContain("terminal.run");
      expect(readReservations(repo, OPTS)).toEqual([]);
    },
  );
});

describe("Fighters from Lieutenant templates", () => {
  const tmpl = (repo: string, slug: string) => {
    const t = loadTemplates({ repoRoot: repo, home: base }).find(
      (x) => x.slug === slug,
    );
    if (t === undefined) throw new Error(`no template ${slug}`);
    return toAgentTemplate(t);
  };
  const setup = async () => {
    const repo = await sampleRepo();
    const core = fakeCore(
      term({
        address: "t1",
        labels: { "fleet.task": TASK, "fleet.role": "commander" },
      }),
    );
    getBerth(repo, TASK, OPTS);
    return { repo, core };
  };
  const deps = { home: base, ledger: LEDGER, probe: () => null, ...noSleep };

  test("a test-runner Fighter gets Haiku, low effort, only its tools, and the template label", async () => {
    const { repo, core } = await setup();
    const cls = findShipClass("claude-code");
    const t = tmpl(repo, "test-runner");
    const r = await launchFighter(
      core.client,
      {
        target: TG1,
        repo,
        parent: "t1",
        shipClass: cls,
        model: t.model,
        template: t,
        files: ["src/a.ts"],
      },
      deps,
    );
    const run = core.calls.find((c) => c.method === "terminal.run")
      ?.params as Record<string, unknown>;
    const argv = JSON.stringify(run);
    expect(argv).toContain("haiku");
    expect(argv).toContain("low");
    expect(argv).toContain("Bash(bun test:*)");
    expect(argv).not.toContain("Bash(git");
    expect(r.template).toBe("test-runner");
    expect(r.labels["fleet.template"]).toBe("test-runner");
    const sent = core.calls.find((c) => c.method === "terminal.send")?.params
      .text as string;
    expect(sent).toContain("How you are built");
    expect(sent).toContain("Do not run git");
  });

  test("with no card a templated Fighter gets the whole pack in its place and stays strict; with no pack either, the owner's user scope stays (task P29.SS5.SH1.T2)", async () => {
    const PACK = ["Rule pack (in full)", "  - Every made-up rule."];
    const launch = async (fullPack: () => string[] | null) => {
      const { repo, core } = await setup();
      const t = tmpl(repo, "test-runner");
      await launchFighter(
        core.client,
        {
          target: TG1,
          repo,
          parent: "t1",
          shipClass: findShipClass("claude-code"),
          model: t.model,
          template: t,
          files: ["src/a.ts"],
        },
        { ...deps, ruleCard: () => null, fullPack },
      );
      const run = core.calls.find((c) => c.method === "terminal.run")
        ?.params as Record<string, unknown>;
      const sent = core.calls.find((c) => c.method === "terminal.send")?.params
        .text as string;
      const argv = run.argv as string[];
      return { argv, sent, settings: argv[argv.indexOf("--settings") + 1] };
    };
    const full = await launch(() => PACK);
    expect(full.sent).toContain(`\n\n${PACK.join("\n")}\n\nRules\n`);
    expect(full.argv[full.argv.indexOf("--setting-sources") + 1]).toBe(
      "project,local",
    );
    expect(full.settings).toContain("claudeMdExcludes");
    const none = await launch(() => null);
    expect(none.sent).not.toContain("Rule pack");
    expect(none.argv).not.toContain("--setting-sources");
    expect(none.settings).not.toContain("claudeMdExcludes");
  });

  test("a Commander template is refused naming the rank, and nothing starts", async () => {
    const { repo, core } = await setup();
    const t = tmpl(repo, "database");
    const e = await launchFighter(
      core.client,
      {
        target: TG1,
        repo,
        parent: "t1",
        shipClass: findShipClass("claude-code"),
        template: t,
        files: ["src/a.ts"],
      },
      deps,
    ).catch((x) => x);
    expect(e).toBeInstanceOf(FighterError);
    expect(e.kind).toBe("wrong_rank");
    expect(e.message).toContain("commander template");
    expect(core.calls.some((c) => c.method === "terminal.run")).toBe(false);
    expect(readReservations(repo, OPTS)).toHaveLength(0);
  });

  test("fleetctl fighter launch --agent database is refused, naming the rank", async () => {
    const { repo } = await setup();
    const errs: string[] = [];
    const code = await runFighterCommand(
      ["launch", "--target", TG1, "--agent", "database", "--repo", repo],
      {
        out: () => {},
        err: (l) => errs.push(l),
        home: base,
        caller: "t1",
        connect: async () => ({ close: () => {} }) as never,
      },
    );
    expect(code).toBe(1);
    expect(errs.join("\n")).toContain("commander template");
  });

  test("the Commander's brief lists the Fighter templates, one line each", () => {
    const lines = fighterTemplateLines({ repoRoot: base, home: base });
    const text = lines.join("\n");
    for (const slug of ["test-runner", "code-search", "data-entry"])
      expect(text).toContain(`  ${slug}: `);
    expect(text).not.toContain("  database: ");
  });
});

describe.skipIf(findHc() === undefined)(
  "two Fighters in a private herdr-core",
  () => {
    let core: PrivateCore;
    let session: HcSession | undefined;
    beforeAll(() => {
      core = startPrivateCore(findHc() as string);
    });
    afterAll(() => {
      session?.close();
      core?.stop();
    });

    // biome-ignore lint/suspicious/noExplicitAny: the shape depends on the verb
    function hcJson(args: string[]): any {
      const r = spawnSync(findHc() as string, [...args, "--json"], {
        env: core.env,
        encoding: "utf8",
        windowsHide: true,
        timeout: 60_000,
      });
      if (r.status !== 0) throw new Error(`hc ${args.join(" ")}: ${r.stderr}`);
      return JSON.parse(r.stdout);
    }

    async function until(
      what: string,
      f: () => Promise<boolean>,
    ): Promise<void> {
      for (let i = 0; i < 120; i++) {
        if (await f()) return;
        await new Promise((r) => setTimeout(r, 250));
      }
      throw new Error(`timed out waiting for ${what}`);
    }

    test("launch, refuse a reserved file, report, accept, tear down", async () => {
      const repo = await sampleRepo();
      session ??= await core.connect(60_000);
      const client = createHcClient(session);
      const ops = createTerminalOps(client);
      const tg2 = await addItem(
        repo,
        {
          level: "item",
          title: "Second target",
          parent: TASK,
          desc: "Files: src/b.ts",
        },
        OPTS,
      );
      const tg3 = await addItem(
        repo,
        { level: "item", title: "Third target", parent: TASK },
        OPTS,
      );
      const fighter = async (args: string[]) => {
        const out: string[] = [];
        const err: string[] = [];
        const code = await runFighterCommand(args, {
          out: (l) => out.push(l),
          err: (l) => err.push(l),
          home: base,
          classes: [LT],
          connectOptions: { env: core.env },
        });
        return { code, out, err };
      };

      const cmd = await dispatchTask(
        client,
        { task: TASK, repo, kind: "build", shipClass: CMD },
        { home: base, ledger: LEDGER },
      );
      const launch = (target: string, extra: string[]) =>
        fighter([
          "launch",
          "--target",
          target,
          "--parent",
          cmd.address,
          "--repo",
          repo,
          "--json",
          ...extra,
        ]);

      const one = await launch(TG1, ["--files", "src/a.ts"]);
      expect(one.err).toEqual([]);
      const two = await launch(tg2.id, []);
      expect(two.err).toEqual([]);
      const a = JSON.parse(one.out.join("\n"));
      const b = JSON.parse(two.out.join("\n"));

      // `hc get --json`: the Commander is the parent; the Target and the rank are labels.
      for (const [f, target] of [
        [a, TG1],
        [b, tg2.id],
      ] as const) {
        const got = hcJson(["get", f.address]) as Terminal;
        expect(got.parent).toBe(cmd.address);
        expect(got.labels).toMatchObject({
          "fleet.target": target,
          "fleet.rank": "lieutenant",
          "fleet.role": "fighter",
          "fleet.task": TASK,
          "fleet.ship": SHIP,
        });
        expect(realpathSync(got.cwd)).toBe(realpathSync(cmd.berth.path));
      }
      expect(statusOf(repo, TG1)).toBe("doing");

      // A third Fighter asking for a reserved file is refused; nothing starts.
      const third = await launch(tg3.id, ["--files", "src/*.ts"]);
      expect(third.code).toBe(1);
      expect(JSON.parse(third.err.join("\n")).error.kind).toBe("reserved");
      const live = await client.call("terminal.list", {
        all: true,
        labels: { "fleet.target": tg3.id },
      });
      expect(live.terminals).toEqual([]);
      expect(statusOf(repo, tg3.id)).toBe("backlog");

      // The Lieutenants report to their parent with `hc send`, then finish.
      await until("both reports at the Commander", async () => {
        const text = (await ops.read(cmd.address)).text;
        return (
          text.includes(`Target ${TG1} done`) &&
          text.includes(`Target ${tg2.id} done`)
        );
      });
      await until("both Lieutenants idle", async () => {
        const rows = (await listAgents(client)).filter(
          (r) => r.address === a.address || r.address === b.address,
        );
        return rows.length === 2 && rows.every((r) => r.state === "idle");
      });

      // Acceptance marks each Target done, releases its files and removes its terminal.
      for (const target of [TG1, tg2.id]) {
        const r = await fighter(["accept", "--target", target, "--repo", repo]);
        expect(r.err).toEqual([]);
        expect(r.code).toBe(0);
        expect(statusOf(repo, target)).toBe("done");
      }
      expect(readReservations(repo, OPTS)).toEqual([]);
      const afterAccept = await client.call("terminal.list", {
        all: true,
        labels: { "fleet.role": "fighter" },
      });
      expect(afterAccept.terminals).toEqual([]);
      // Accepting again is harmless, and the released file can be reserved again.
      expect(
        (await fighter(["accept", "--target", TG1, "--repo", repo])).code,
      ).toBe(0);
      const again = await launch(tg3.id, ["--files", "src/a.ts"]);
      expect(again.err).toEqual([]);

      const kinds = kindsOf(repo);
      expect(kinds.filter((k) => k === FIGHTER_LAUNCH_EVENT)).toHaveLength(3);
      expect(kinds.filter((k) => k === FIGHTER_ACCEPT_EVENT)).toHaveLength(3);

      // Tear the Commander down: its Fighter goes with it and no terminal is left.
      await teardownTask(
        client,
        { task: TASK, repo, force: true },
        { home: base, ledger: LEDGER },
      );
      expect(await listAgents(client, { all: true })).toEqual([]);
      expect(
        (await client.call("terminal.list", { all: true })).terminals,
      ).toEqual([]);
      expect(listBerths(repo)).toEqual([]);
    });
  },
);
