// Plan task P9.SS1.SH2.T15: answering a decision records it once and the blocked plan task it came from is
// released (no duplicate on refresh); a decision with no options gets suggested ones, asked once.
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { holdTask, runHoldCommand } from "../src/hold.ts";
import { type Plan, planPath, readPlan } from "../src/plan-store.ts";
import { addProvider } from "../src/providers.ts";
import { type SecretBackend, storeSecret } from "../src/secret-store.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-once-")));
const fleetHome = join(base, "home");
const repo = join(base, "repo");
const store = new Map<string, string>();
const backend: SecretBackend = {
  set: async (k, v) => void store.set(k.name, v),
  get: async (k) => store.get(k.name) ?? null,
  remove: async (k) => store.delete(k.name),
};
let server: Server;
let asked = 0;
let reply = "";
const GOOD = JSON.stringify([
  { text: "Files", recommended: true, reason: "Simplest" },
  { text: "Database", recommended: false, reason: "Queryable" },
]);

const T1 = "P1.SS1.SH1.T1";
const T2 = "P1.SS1.SH1.T2";
const item = (id: string, ref: number, status: "blocked" | "doing") => ({
  id,
  level: "task" as const,
  parent: "P1.SS1.SH1",
  title: `Which store for ${id}?`,
  status,
  desc: "Options: files or a database.",
  ref,
  after: [],
  priority: "normal" as const,
  ...(status === "blocked" ? { blocked_reason: "waits on the owner" } : {}),
});

async function run(...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(
    args,
    (l) => out.push(l),
    (l) => err.push(l),
  );
  return { code, out: out.join("\n"), err: err.join("\n") };
}
const suggest = (...args: string[]) => {
  const out: string[] = [];
  return runHoldCommand(["suggest", ...args, "--root", repo, "--json"], {
    out: (l) => out.push(l),
    err: () => {},
    home: base,
    suggest: { fleetHome, secrets: { fleetHome, backend } },
  }).then((code) => ({ code, json: JSON.parse(out.join("\n") || "null") }));
};

beforeAll(async () => {
  mkdirSync(repo);
  spawnSync("git", ["init", "-q"], { cwd: repo });
  commission(repo, { fleetHome });
  process.env.FLEET_HOME = fleetHome;
  const lvl = (
    id: string,
    level: "epic" | "feature" | "sprint",
    parent: string | null,
  ) => ({
    id,
    level,
    parent,
    title: id,
    status: "doing" as const,
    desc: "",
  });
  const plan: Plan = {
    title: "t",
    project: "p",
    labels: {
      epic: "Planet",
      feature: "Space Station",
      sprint: "Ship",
      task: "Task",
      item: "Target",
    },
    items: [
      lvl("P1", "epic", null),
      lvl("P1.SS1", "feature", "P1"),
      lvl("P1.SS1.SH1", "sprint", "P1.SS1"),
      item(T1, 1, "blocked"),
      item(T2, 2, "blocked"),
    ],
  };
  mkdirSync(join(repo, ".fleet", "ledger"), { recursive: true });
  await Bun.write(planPath(repo), `${JSON.stringify(plan, null, 1)}\n`);
  server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      if (req.url === "/v1/models")
        return void res.end(JSON.stringify({ data: [{ id: "local-model" }] }));
      asked++;
      res.end(JSON.stringify({ choices: [{ message: { content: reply } }] }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  await storeSecret("k", "s", { home: base, fleetHome, backend });
  addProvider(
    { name: "omlx", server: `http://127.0.0.1:${port}/v1`, key: "k" },
    { fleetHome },
  );
});
afterAll(() => {
  server.close();
  rmSync(base, { recursive: true, force: true });
});

describe("answering releases the blocked task it came from", () => {
  test("a blocked plan task is unblocked by the answer, once, and the answer is recorded once", async () => {
    const held = await run(
      "hold",
      T1,
      "--root",
      repo,
      "--prompt",
      "Which store?",
      "--option",
      "Files",
      "--option",
      "Database",
      "--reasons",
      "plan",
    );
    expect(held.code).toBe(0);
    const id = `${T1}.D1`;
    const ans = await run(
      "answer",
      id,
      "--root",
      repo,
      "--option",
      "1",
      "--words",
      "Files please",
    );
    expect(ans.code).toBe(0);
    const plan = readPlan(repo) as Plan;
    const origin = plan.items.find((i) => i.id === T1);
    expect(origin?.status).toBe("todo");
    expect(origin?.blocked_reason).toBeUndefined();
    const b = JSON.parse((await run("bearings", "--json", "--root", repo)).out);
    expect(b.decisions ?? []).toEqual([]);
    expect(
      b.answered[0].holds.filter((h: { id: string }) => h.id.startsWith(T1)),
    ).toHaveLength(1);
    // Answering again is refused: the decision is recorded once.
    expect(
      (await run("answer", id, "--root", repo, "--words", "again")).code,
    ).toBe(1);
  });

  test("another open decision on the same task keeps it blocked", async () => {
    const mk = (n: string) =>
      run(
        "hold",
        T2,
        "--root",
        repo,
        "--prompt",
        n,
        "--option",
        "a",
        "--option",
        "b",
        "--reasons",
        "r",
      );
    await mk("one");
    await mk("two");
    await run("answer", `${T2}.D1`, "--root", repo, "--option", "1");
    expect(
      (readPlan(repo) as Plan).items.find((i) => i.id === T2)?.status,
    ).toBe("blocked");
    await run("answer", `${T2}.D2`, "--root", repo, "--option", "1");
    expect(
      (readPlan(repo) as Plan).items.find((i) => i.id === T2)?.status,
    ).toBe("todo");
  });
});

describe("hold suggest: options for a decision with none, asked once", () => {
  test("a plan task: the model is asked once, the second call is cached", async () => {
    reply = GOOD;
    asked = 0;
    const a = await suggest(T1);
    expect(a.json.options).toHaveLength(2);
    expect(a.json.options[0]).toMatchObject({
      text: "Files",
      recommended: true,
      reason: "Simplest",
    });
    expect(asked).toBe(1);
    const b = await suggest(T1);
    expect(b.json.cached).toBe(true);
    expect(b.json.options).toHaveLength(2);
    expect(asked).toBe(1);
  });

  test("no model answers: the fixed blocked-task fallback, a warning, and a failure is never remembered", async () => {
    reply = "not json";
    asked = 0;
    const a = await suggest(T2);
    expect(a.json.fallback).toBe(true);
    expect(a.json.warning).toContain("no model answered");
    expect(a.json.options.map((o: { text: string }) => o.text)).toEqual([
      "Unblock it: carry on with the recommended next step",
      "Keep it blocked for now",
      "Drop this task",
    ]);
    expect(
      a.json.options.filter((o: { recommended: boolean }) => o.recommended),
    ).toHaveLength(1);
    const askedOnce = asked;
    expect(askedOnce).toBeGreaterThan(0);
    await suggest(T2);
    expect(asked).toBeGreaterThan(askedOnce);
  });

  test("a hold with one option gets the suggested options written onto it", async () => {
    reply = GOOD;
    // An old hold recorded with one option (before every hold got two or more).
    const held = await holdTask(
      repo,
      { origin: T1, prompt: "Thin one", options: ["Only"], reasons: "r" },
      { home: base },
    );
    const id = held.id;
    const a = await suggest(id);
    expect(a.json.options).toHaveLength(2);
    const h = (readPlan(repo) as Plan).items.find((i) => i.id === id)?.hold;
    expect(h?.options).toHaveLength(2);
    const asked0 = asked;
    await suggest(id);
    expect(asked).toBe(asked0);
  });
});

// Plan task P9.SS1.SH2.T14: `fleetctl hold` with fewer than two options asks the cheap model at once and
// writes the suggestions onto the hold, so `hold list` (and bearings, the Decisions screen's source) show them.
const holdNow = (...args: string[]) => {
  const out: string[] = [];
  const err: string[] = [];
  return runHoldCommand([...args, "--root", repo], {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    home: base,
    suggest: { fleetHome, secrets: { fleetHome, backend } },
  }).then((code) => ({ code, out: out.join("\n"), err: err.join("\n") }));
};
const openList = async () =>
  JSON.parse((await holdNow("list", "--json")).out) as {
    id: string;
    choices: { text: string; recommended: boolean; reason: string }[];
  }[];

describe("hold with fewer than two options: suggested options at once", () => {
  test("no options: the hold is made and gets 2 to 4 options, one recommended, in hold list", async () => {
    reply = GOOD;
    asked = 0;
    const h = await holdNow(T2, "--prompt", "A fresh question with no options");
    expect(h.code).toBe(0);
    expect(h.out).toContain("(recommended)");
    expect(asked).toBe(1);
    const id = /held (\S+):/.exec(h.out)?.[1] as string;
    const mine = (await openList()).find((x) => x.id === id);
    expect(mine?.choices.length).toBeGreaterThanOrEqual(2);
    expect(mine?.choices.length).toBeLessThanOrEqual(4);
    expect(mine?.choices.filter((c) => c.recommended)).toHaveLength(1);
    expect(mine?.choices.every((c) => c.reason !== "")).toBe(true);
    // The fallback written at once was replaced by the model's options (P8.SS1.SH1.T52).
    expect(mine?.choices.map((c) => c.text)).toEqual(["Files", "Database"]);
  });

  test("no model answers: the hold stands with the fixed Yes / No / Not now fallback, a warning, and exit 0", async () => {
    reply = "not json";
    const h = await holdNow(T2, "--prompt", "Nobody answers this one");
    expect(h.code).toBe(0);
    expect(h.err).toContain("warning: 0 options given");
    expect(h.err).toContain("no model answered");
    const id = /held (\S+):/.exec(h.out)?.[1] as string;
    const choices = (await openList()).find((x) => x.id === id)?.choices;
    expect(choices?.map((c) => c.text)).toEqual([
      "Yes, go ahead",
      "No",
      "Not now",
    ]);
    expect(choices?.filter((c) => c.recommended)).toHaveLength(1);
    expect(choices?.every((c) => c.reason !== "")).toBe(true);
  });

  test("--no-suggest with fewer than two options: a warning and the fallback added at once, no model asked", async () => {
    asked = 0;
    const h = await holdNow(
      T2,
      "--prompt",
      "Ship it?",
      "--option",
      "Ship it today",
      "--no-suggest",
    );
    expect(h.code).toBe(0);
    expect(h.err).toContain("warning: 1 option given");
    expect(asked).toBe(0);
    const id = /held (\S+):/.exec(h.out)?.[1] as string;
    const choices = (await openList()).find((x) => x.id === id)?.choices;
    expect(choices?.map((c) => c.text)).toEqual([
      "Ship it today",
      "Yes, go ahead",
      "No",
      "Not now",
    ]);
    expect(choices?.filter((c) => c.recommended).map((c) => c.text)).toEqual([
      "Ship it today",
    ]);
  });

  test("--no-suggest and a hold with two or more options never ask the model", async () => {
    reply = GOOD;
    asked = 0;
    expect(
      (await holdNow(T2, "--prompt", "Answered at once", "--no-suggest")).code,
    ).toBe(0);
    expect(
      (
        await holdNow(
          T2,
          "--prompt",
          "Has two",
          "--option",
          "a",
          "--option",
          "b",
          "--reasons",
          "r",
        )
      ).code,
    ).toBe(0);
    expect(asked).toBe(0);
  });
});
