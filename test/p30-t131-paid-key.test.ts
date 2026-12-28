// Task P30.SS1.SH1.T131: a program signed in with a paid key is not started unless the fleet
// settings allow it, on dispatch and on the watcher's restart alike. The Codex here is a
// stand-in shell script on PATH that prints what Codex 0.172 prints; the real one never runs.
// A fake core stands in for the terminal core, so nothing is started.
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import {
  codexSignIn,
  findShipClass,
  launchAgent,
  type ShipClass,
} from "../src/adapters.ts";
import { commission } from "../src/commission.ts";
import { dispatchTask } from "../src/dispatch.ts";
import {
  type FleetSettings,
  readFleetSettings,
  writeFleetSettings,
} from "../src/fleet-home.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { importPlan } from "../src/plan-store.ts";
import {
  createSupervisorRuntime,
  runSupervisorPass,
} from "../src/supervisor.ts";
import { wakeQueuePaths } from "../src/wake-queue.ts";

setDefaultTimeout(120_000);

const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-paid-key-")));
const bin = join(base, "bin");
const fleetHome = join(base, "fleet-home");
const ANSWER = join(base, "answer");
const SECRET = "sk-proj-***QZ7XW";
const NAMES = ["PATH", "FLEET_HOME", "FLEETCTL_NO_SIGNIN_CHECK"];
const saved: Record<string, string | undefined> = {};

const SAYS = {
  key: `Logged in using an API key - ${SECRET}`,
  plan: "Logged in using ChatGPT",
  silent: "",
};
const signedInWith = (how: keyof typeof SAYS): void =>
  writeFileSync(ANSWER, `${SAYS[how]}\n`);
const settings = (s: Record<string, unknown>): void =>
  writeFileSync(join(fleetHome, "settings.json"), JSON.stringify(s));

beforeAll(() => {
  mkdirSync(bin);
  mkdirSync(fleetHome);
  const codex = join(bin, "codex");
  // Codex prints this on standard error.
  writeFileSync(
    codex,
    `#!/bin/sh\n[ "$1 $2" = "login status" ] && cat '${ANSWER}' >&2\n`,
  );
  chmodSync(codex, 0o755);
});
// The environment is the whole run's: set before each test and put back after it.
beforeEach(() => {
  for (const name of NAMES) saved[name] = process.env[name];
  process.env.PATH = `${bin}${delimiter}${saved.PATH}`;
  process.env.FLEET_HOME = fleetHome;
  delete process.env.FLEETCTL_NO_SIGNIN_CHECK;
  settings({});
  signedInWith("silent");
});
afterEach(() => {
  for (const name of NAMES) {
    const value = saved[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

const CODEX = (): ShipClass => findShipClass("codex") as ShipClass;
const noSleep = { sleep: async () => {}, now: () => 0 };

/** A core that keeps the terminals it is asked to run; each is idle at once. */
function fakeCore() {
  const live: Terminal[] = [];
  let runs = 0;
  const client = {
    // biome-ignore lint/suspicious/noExplicitAny: a test double for the generic client
    call: (async (method: string, params: any) => {
      if (method === "terminal.list")
        return { terminals: live, hidden_finished: 0, machines: [] };
      if (method === "terminal.run") {
        const t = {
          address: `t${++runs}`,
          argv: params.argv,
          cwd: params.cwd,
          labels: params.labels,
          state: "live",
          status: { state: "idle" },
          turn: 0,
        } as unknown as Terminal;
        live.push(t);
        return { address: t.address };
      }
      if (method === "terminal.get")
        return live.find((t) => t.address === params.terminal);
      if (method === "terminal.send") return { turn: 1 };
      if (method === "terminal.read")
        return { text: "", complete: true, how: "screen" };
      if (method === "terminal.rm") live.length = 0;
      return {};
    }) as never,
  };
  return { client, live, runs: () => runs };
}

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

const TASK = "P1.SS1.SH2.T1";
let n = 0;
async function sampleRepo(): Promise<string> {
  const dir = join(base, `repo${n++}`);
  mkdirSync(dir);
  git(dir, "init", "-q");
  git(dir, "config", "user.email", "t@example.invalid");
  git(dir, "config", "user.name", "t");
  writeFileSync(join(dir, ".gitignore"), ".fleet/\n");
  git(dir, "add", ".gitignore");
  git(dir, "commit", "-q", "-m", "init");
  commission(dir, { fleetHome });
  await importPlan(
    dir,
    readFileSync(join(import.meta.dir, "fixtures", "plan-sample.json"), "utf8"),
    { home: base },
  );
  return dir;
}

const dispatch = (core: ReturnType<typeof fakeCore>, repo: string) =>
  dispatchTask(
    core.client,
    { task: TASK, repo, kind: "build", shipClass: CODEX() },
    { home: base, ledger: { home: base, mirrorDir: null }, ...noSleep },
  );
const ledger = (repo: string) =>
  readFileSync(join(repo, ".fleet", "ledger", "events.jsonl"), "utf8");

test("the words of codex login status", () => {
  expect(codexSignIn(SAYS.key)).toBe("key");
  expect(codexSignIn("Logged in using Amazon Bedrock API key")).toBe("key");
  expect(codexSignIn("Logged in using Amazon Bedrock AWS access keys")).toBe(
    "key",
  );
  expect(codexSignIn(SAYS.plan)).toBe("plan");
  expect(codexSignIn("Not logged in")).toBe("unknown");
  expect(codexSignIn("")).toBe("unknown");
});

describe.skipIf(process.platform === "win32")(
  "a stand-in Codex on PATH",
  () => {
    test("dispatch refuses a paid key: the reason is named, nothing starts, the key is kept nowhere", async () => {
      signedInWith("key");
      const repo = await sampleRepo();
      const core = fakeCore();
      const said = await dispatch(core, repo).then(
        () => "started",
        (e: Error) => e.message,
      );
      expect(said).toContain("OpenAI Codex CLI was not started: on ");
      expect(said).toContain("paid API key, which is billed by use");
      expect(core.runs()).toBe(0);
      expect(core.live).toHaveLength(0);
      expect(said).not.toContain("QZ7XW");
      expect(ledger(repo)).not.toContain("QZ7XW");
    });

    test("a plan sign-in starts, with nothing said about it", async () => {
      signedInWith("plan");
      const core = fakeCore();
      const r = await dispatch(core, await sampleRepo());
      expect(core.runs()).toBe(1);
      expect(r.warnings.join("\n")).not.toContain("signed in");
    });

    test("no answer: it starts, and one line says it could not be told", async () => {
      signedInWith("silent");
      const core = fakeCore();
      const r = await dispatch(core, await sampleRepo());
      expect(core.runs()).toBe(1);
      expect(
        r.warnings.filter((w) => w.startsWith("could not tell how ")),
      ).toHaveLength(1);
    });

    test("the fleet setting allows a paid key", async () => {
      signedInWith("key");
      settings({ paid_keys: "allow" });
      // A save of the settings keeps the allowance.
      writeFleetSettings(
        fleetHome,
        readFleetSettings(fleetHome) as FleetSettings,
      );
      const core = fakeCore();
      await dispatch(core, await sampleRepo());
      expect(core.runs()).toBe(1);
    });

    test("a launch pointed at another model provider does not use the sign-in", async () => {
      signedInWith("key");
      const core = fakeCore();
      await launchAgent(
        core.client,
        CODEX(),
        { extraArgs: ["-c", 'model_provider="starfleet"'] },
        noSleep,
      );
      expect(core.runs()).toBe(1);
    });

    test("the suite's skip switch does nothing outside a test run", async () => {
      signedInWith("key");
      const script = join(base, "outside.ts");
      const out = join(base, "outside.txt");
      const adapters = join(import.meta.dir, "..", "src", "adapters.ts");
      // It waits until its shell is gone, so no `bun test` is among its parents.
      writeFileSync(
        script,
        `import { renameSync, writeFileSync } from "node:fs";
import { findShipClass, launchAgent } from ${JSON.stringify(adapters)};
while (process.ppid !== 1) await Bun.sleep(20);
let said = "started";
const client = { call: async () => { throw new Error("started"); } };
try {
  await launchAgent(client as never, findShipClass("codex")!);
} catch (e) {
  said = (e as Error).message;
}
writeFileSync(${JSON.stringify(`${out}.tmp`)}, said);
renameSync(${JSON.stringify(`${out}.tmp`)}, ${JSON.stringify(out)});
`,
      );
      spawnSync(
        "/bin/sh",
        ["-c", `'${process.execPath}' '${script}' >/dev/null 2>&1 &`],
        { env: { ...process.env, FLEETCTL_NO_SIGNIN_CHECK: "1" } },
      );
      for (let i = 0; i < 600 && !existsSync(out); i++) await Bun.sleep(50);
      expect(readFileSync(out, "utf8")).toContain("billed by use");
    });

    test("inside a test run the switch skips the check", async () => {
      signedInWith("key");
      process.env.FLEETCTL_NO_SIGNIN_CHECK = "1";
      try {
        const core = fakeCore();
        await launchAgent(core.client, CODEX(), {}, noSleep);
        expect(core.runs()).toBe(1);
      } finally {
        delete process.env.FLEETCTL_NO_SIGNIN_CHECK;
      }
    });

    test("the watcher's restart is refused the same way", async () => {
      signedInWith("plan");
      const repo = await sampleRepo();
      await dispatch(fakeCore(), repo);
      signedInWith("key");
      const after = fakeCore(); // the Commander's terminal is gone
      const actions = await runSupervisorPass(
        after.client,
        createSupervisorRuntime(0),
        {
          fleetHome,
          wakes: wakeQueuePaths(fleetHome),
          now: 100_000,
          getProviderLeftPct: () => 80,
        },
      );
      expect(after.runs()).toBe(0);
      expect(
        actions.find((a) => a.kind === "not_started" && a.task === TASK)
          ?.detail,
      ).toContain("billed by use");
      expect(ledger(repo)).not.toContain("QZ7XW");
    });
  },
);
