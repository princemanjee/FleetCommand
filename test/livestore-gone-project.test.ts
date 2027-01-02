// A project that is no longer registered leaves the live store (P32.SS1.SH2.T61). The feed runs against a store
// held in memory, and reads the real registry file of a temporary fleet home.
import { afterEach, expect, test } from "bun:test";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeSpacedockRegistry } from "../src/fleet-home.ts";
import {
  createFeed,
  PLAN_HASHES_FILE,
  POSITIONS_FILE,
} from "../src/livestore-feed.ts";
import { writeJoin } from "../src/livestore-health.ts";
import {
  type NatsConn,
  NatsError,
  type NatsMessage,
} from "../src/livestore-nats.ts";
import { storeDir } from "../src/livestore-users.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function fakeStore() {
  const kv = new Map<string, string>();
  const connect = async (): Promise<NatsConn> => ({
    errors: [],
    close() {},
    async request(subject, payload): Promise<NatsMessage> {
      const ok = (j: unknown): NatsMessage => ({
        subject: "r",
        data: JSON.stringify(j),
      });
      if (subject.startsWith("$JS.API.STREAM.CREATE")) return ok({});
      if (subject.startsWith("$JS.API.STREAM.INFO.KV_")) {
        const filter = String(
          (JSON.parse(payload || "{}") as { subjects_filter?: string })
            .subjects_filter ?? "",
        );
        const prefix = filter.replace(/>$/, "");
        const subjects = Object.fromEntries(
          [...kv.keys()].filter((s) => s.startsWith(prefix)).map((s) => [s, 1]),
        );
        return ok({ state: { subjects }, total: Object.keys(subjects).length });
      }
      if (subject.startsWith("$JS.API.STREAM.MSG.GET.KV_")) {
        const v = kv.get(
          (JSON.parse(payload) as { last_by_subj: string }).last_by_subj,
        );
        return v === undefined
          ? ok({ error: { code: 404, err_code: 10037 } })
          : ok({
              message: {
                data: Buffer.from(v).toString("base64"),
                time: new Date().toISOString(),
              },
            });
      }
      if (subject.startsWith("$KV.")) {
        if (payload === "") kv.delete(subject);
        else kv.set(subject, payload);
        return ok({ seq: 1 });
      }
      if (subject.startsWith("log.")) return ok({ seq: 1 });
      throw new NatsError(`unexpected ${subject}`);
    },
  });
  /** The keys held for one project of `machine`, as `<bucket>.<id>`. */
  const of = (project: string, machine = "pc"): string[] =>
    [...kv.keys()]
      .flatMap((s) => {
        const [, bucket, m, sd, ...id] = s.split(".");
        return m === machine && sd === project
          ? [`${bucket}.${id.join(".")}`]
          : [];
      })
      .sort();
  return { kv, connect, of };
}

function rig() {
  const root = mkdtempSync(join(tmpdir(), "livestore-gone-"));
  dirs.push(root);
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  writeJoin(home, {
    machine: "pc",
    hub: "mac",
    host: "127.0.0.1",
    tcpPort: 4222,
    wsPort: 8080,
    joinedAt: new Date().toISOString(),
  });
  const project = (name: string) => {
    const path = join(root, name);
    const ledger = join(path, ".fleet", "ledger");
    mkdirSync(ledger, { recursive: true });
    const record = (kind: string, data: Record<string, unknown>) =>
      appendFileSync(
        join(ledger, "events.jsonl"),
        `${JSON.stringify({ v: 1, id: `${name}-${kind}`, ts: new Date().toISOString(), kind, actor: "cmd-P1.T1", data })}\n`,
      );
    record("ship.dispatch", { task: "P1.T1", name: "cmd-P1.T1" });
    record("message.say", { from: "cmd-P1.T1", to: "admiral", text: "which?" });
    record("usage.tokens", { task: "P1.T1", input: 5 });
    writeFileSync(
      join(ledger, "plan.json"),
      JSON.stringify({
        title: name,
        items: [
          { id: "P1.T1", level: "task", title: "a", status: "backlog" },
          {
            id: "P1.T2",
            level: "task",
            title: "b",
            status: "backlog",
            hold: { question: "which?" },
          },
        ],
      }),
    );
    writeFileSync(
      join(ledger, "bugs.json"),
      JSON.stringify({
        bugs: [{ id: "B1", project: name, title: "t", task: "P1.T1" }],
      }),
    );
    return { name, path };
  };
  const alpha = project("alpha");
  const beta = project("beta");
  const register = (...docks: { name: string; path: string }[]) =>
    writeSpacedockRegistry(home, docks, { marks: false });
  register(alpha, beta);
  const registry = join(home, "spacedocks.json");
  const store = fakeStore();
  // Rows of another machine, under the same project name.
  store.kv.set("$KV.tasks.mac.beta.P1.T1", "{}");
  store.kv.set("$KV.spacedocks.mac.beta.listing", "{}");
  const feed = () => {
    const f = createFeed({
      fleetHome: home,
      connect: store.connect,
      password: async () => "pw",
      berths: () => [],
      // A terminal of beta stays open throughout.
      agentPass: async () => [
        { spacedock: "beta", agents: [{ task: "P1.T9", status: "working" }] },
      ],
    });
    if (f === null) throw new Error("no feed");
    return f;
  };
  const kept = (file: string) =>
    readFileSync(join(storeDir(home), file), "utf8");
  return { alpha, beta, register, registry, store, feed, kept };
}

const spendOnly = (keys: string[]) => keys.every((k) => k.startsWith("spend."));

test("a de-registered project's rows go at the next pass; the rest stand; registered again it is sent whole", async () => {
  const r = rig();
  const feed = r.feed();
  await feed.pass();
  await feed.pass();
  const alpha = r.store.of("alpha");
  const beta = r.store.of("beta");
  for (const k of [
    "agents.P1.T1",
    "agents.P1.T9",
    "bugs.B1",
    "decisions.P1.T2",
    "decisions.asks-cmd-P1.T1",
    "spacedocks.activity",
    "spacedocks.listing",
    "spacedocks.summary",
    "tasks.P1.T1",
    "tasks.plan",
  ])
    expect(beta).toContain(k);
  expect(beta.some((k) => k.startsWith("spend."))).toBe(true);
  expect(r.kept(POSITIONS_FILE)).toContain("beta");

  r.register(r.alpha);
  await feed.pass();
  await feed.pass();
  expect(r.store.of("beta")).toEqual(
    beta.filter((k) => k.startsWith("spend.")),
  );
  expect(r.store.of("alpha")).toEqual(alpha);
  expect(r.store.of("beta", "mac")).toEqual([
    "spacedocks.listing",
    "tasks.P1.T1",
  ]);
  expect(r.kept(POSITIONS_FILE)).not.toContain("beta");
  expect(r.kept(PLAN_HASHES_FILE)).not.toContain("beta");
  for (const file of ["events.jsonl", "plan.json", "bugs.json"])
    expect(existsSync(join(r.beta.path, ".fleet", "ledger", file))).toBe(true);

  r.register(r.alpha, r.beta);
  await feed.pass();
  await feed.pass();
  expect(r.store.of("beta")).toEqual(beta);
});

test("at the watcher's start, rows of a project that is not registered go too", async () => {
  const r = rig();
  await r.feed().pass();
  const alpha = r.store.of("alpha");
  r.register(r.alpha);
  await r.feed().pass();
  expect(spendOnly(r.store.of("beta"))).toBe(true);
  expect(r.store.of("alpha")).toEqual(alpha);
  expect(r.store.of("beta", "mac")).toHaveLength(2);
  expect(r.kept(POSITIONS_FILE)).not.toContain("beta");
  expect(r.kept(PLAN_HASHES_FILE)).not.toContain("beta");
});

for (const [what, damage] of [
  ["half written", (f: string) => writeFileSync(f, '[{"name":"al')],
  ["not a list", (f: string) => writeFileSync(f, "{}")],
  ["not there", (f: string) => rmSync(f)],
] as const)
  test(`a list of projects that is ${what} deletes nothing, while running and at start`, async () => {
    const r = rig();
    const feed = r.feed();
    await feed.pass();
    await feed.pass();
    const before = [...r.store.kv.keys()].sort();
    damage(r.registry);
    await feed.pass();
    await r.feed().pass();
    expect([...r.store.kv.keys()].sort()).toEqual(before);
  });
