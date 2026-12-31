// Task P30.SS1.SH1.T21 (fix plan G4): an answer made from a proof or test window (its own Herdr home or core) is
// recorded `by: proof`, never as the Fleet Admiral's, wakes nobody and stays out of the real owner-input store.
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
import { pathToFileURL } from "node:url";
import { answerWakePass } from "../src/answer-wakes.ts";
import { askApproval, decideApproval } from "../src/approvals.ts";
import { commission } from "../src/commission.ts";
import { addHold, runAnswerCommand } from "../src/hold.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import { runMailboxCommand, SAY_KIND } from "../src/mailbox.ts";
import {
  COPY_DIR_ENV,
  OWNER_INPUT_KIND,
  parseBackup,
  runOwnerInputsCommand,
} from "../src/owner-inputs.ts";
import {
  type Plan,
  type PlanItem,
  planPath,
  readPlan,
} from "../src/plan-store.ts";
import {
  fromProofWindow,
  ownerSpeaker,
  temporaryFolder,
} from "../src/proof-source.ts";
import { ownerSend } from "../src/ships-log.ts";
import { setExecHandler, setHomes } from "./herdr-mod-mock.ts";

const mod = (name: string) =>
  pathToFileURL(join(import.meta.dir, "..", "mods", "fleet-view", name)).href;
const { answerArgs, answerBy } = await import(mod("decisions.js"));
const window = await import(mod("livestore.js"));

const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-proof-answer-")));
afterAll(() => {
  setHomes({ appHome: null });
  rmSync(base, { recursive: true, force: true });
});

const temp = join(tmpdir(), "herdr-proof");
const real = "/Users/someone/.config/herdr-app";

const T = "P1.SS1.SH1.T2";
function plan(): Plan {
  const lvl = (
    id: string,
    level: "epic" | "feature" | "sprint",
    parent: string | null,
  ) => ({ id, level, parent, title: id, status: "doing" as const, desc: "" });
  const task: PlanItem = {
    id: T,
    level: "task",
    parent: "P1.SS1.SH1",
    title: "Choose",
    status: "blocked",
    desc: "",
    ref: 1,
    after: [],
    priority: "high",
  };
  return {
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
      task,
    ],
  };
}

/** Answers one decision the way the Decisions page does, from the given environment. */
async function answerWith(name: string, env: Record<string, string>) {
  const fleetHome = join(base, `${name}-home`);
  const root = join(base, name);
  mkdirSync(root);
  spawnSync("git", ["init", "-q", "-b", "main", root]);
  commission(root, { fleetHome });
  mkdirSync(join(root, ".fleet", "ledger"), { recursive: true });
  writeFileSync(planPath(root), `${JSON.stringify(plan(), null, 1)}\n`);
  const { plan: next, item } = addHold(readPlan(root) as Plan, {
    origin: T,
    prompt: "Which?",
    options: [
      { text: "A", recommended: true, reason: "a" },
      { text: "B", recommended: false, reason: "b" },
    ],
    reasons: "r",
  });
  writeFileSync(planPath(root), `${JSON.stringify(next, null, 1)}\n`);
  const spacedocks = [{ name, path: root }];
  answerWakePass(fleetHome, spacedocks, {
    now: () => new Date(Date.now() - 1000),
  });
  const errs: string[] = [];
  const code = await runAnswerCommand(
    ["--root", root, item.id, "--option", "1", "--by", "fleet-admiral"],
    { out: () => {}, err: (l) => errs.push(l), home: fleetHome, env },
  );
  expect({ code, errs }).toEqual({ code: 0, errs: [] });
  const answer = readPlan(root)?.items.find((i) => i.id === item.id)?.hold
    ?.answer;
  return { answer, wakes: answerWakePass(fleetHome, spacedocks) };
}

describe("where an answer comes from", () => {
  test("a temporary Herdr home or core state folder is a proof window", () => {
    expect(fromProofWindow({ HERDR_APP_HOME: temp })).toBe(true);
    expect(fromProofWindow({ XDG_STATE_HOME: "/tmp/fc-1" })).toBe(true);
    expect(
      fromProofWindow({
        LOCALAPPDATA: "C:\\Users\\x\\AppData\\Local\\Temp\\fc-1",
      }),
    ).toBe(true);
    expect(fromProofWindow({})).toBe(false);
    expect(
      fromProofWindow({
        HERDR_APP_HOME: real,
        LOCALAPPDATA: "C:\\Users\\x\\AppData\\Local",
      }),
    ).toBe(false);
  });

  test("the window and fleetctl agree on what a temporary folder is", () => {
    for (const p of [
      temp,
      real,
      "/tmp/a",
      "/private/tmp/a",
      "/var/folders/a",
      "/private/var/folders/a",
      "C:\\Users\\x\\AppData\\Local\\Temp\\a",
      "/srv/tmp/a",
      "",
    ])
      expect([p, window.temporaryFolder(p)]).toEqual([p, temporaryFolder(p)]);
  });

  test("a proof window's answer is recorded by proof and raises no wake", async () => {
    const r = await answerWith("proof", { HERDR_APP_HOME: temp });
    expect(r.answer?.by).toBe("proof");
    expect(r.wakes).toEqual([]);
  });

  test("a real owner answer is unchanged", async () => {
    const r = await answerWith("real", {});
    expect(r.answer?.by).toBe("fleet-admiral");
    expect(r.wakes.length).toBe(1);
  });

  test("the window's answer call says proof only in a proof window", () => {
    const call = () =>
      answerArgs({}, { id: "D1", options: [] }, { mode: "custom", words: "x" });
    setHomes({ appHome: temp });
    expect(answerBy()).toBe("proof");
    expect(call()?.slice(0, 4)).toEqual(["answer", "D1", "--by", "proof"]);
    setHomes({ appHome: real });
    expect(call()?.slice(0, 4)).toEqual([
      "answer",
      "D1",
      "--by",
      "fleet-admiral",
    ]);
  });
});

describe("the owner-input store", () => {
  // A real home is any folder the rule does not call temporary. A test may write one in this checkout's ignored
  // `.fleet/test-scratch/` (src/test-guard.ts), but a copy of the repository may itself lie in the temporary folder
  // (task P31.SS1.SH1.T43). Then it is `/var/tmp`, which the guard lets a test write and the rule takes as real; on
  // Windows, a `.fleet/test-scratch/` beside the temporary folder.
  const checkout = realpathSync(join(import.meta.dir, ".."));
  const elsewhere =
    process.platform === "win32"
      ? join(tmpdir(), "..", ".fleet", "test-scratch")
      : "/var/tmp";
  const outside = temporaryFolder(checkout)
    ? elsewhere
    : join(checkout, ".fleet", "test-scratch");
  mkdirSync(outside, { recursive: true });
  const realTree = realpathSync(mkdtempSync(join(outside, "t21-test-")));
  afterAll(() => rmSync(realTree, { recursive: true, force: true }));
  // Without this the tests below would try the rule on a throwaway home, where it keeps everything.
  test("the home these tests call real is not a temporary folder", () => {
    expect([realTree, temporaryFolder(realTree)]).toEqual([realTree, false]);
  });
  const KINDS = ["decision", "chat", "message", "mailbox", "dialog:text"];
  const at = "2026-12-24T10:00:00.000Z";
  const input = (id: string, kind = "chat", extra = {}) => ({
    v: 1,
    id,
    at,
    kind,
    text: `words of ${id}`,
    ...extra,
  });
  const proofEnv = { HERDR_APP_HOME: temp };
  let n = 0;

  /** A fleet home, project, second machine and window backup under `tree`, and fleetctl on them. */
  function place(tree: string) {
    const at = join(tree, `p${++n}`);
    const home = join(at, "home");
    const root = join(at, "repo");
    const copyDir = join(at, "second");
    mkdirSync(root, { recursive: true });
    spawnSync("git", ["init", "-q", "-b", "main", root]);
    commission(root, { fleetHome: home, allowNested: true });
    const run = async (args: string[], env: Record<string, string> = {}) => {
      const out: string[] = [];
      const code = await runOwnerInputsCommand([...args, "--root", root], {
        out: (l) => out.push(l),
        err: (l) => out.push(l),
        env: { FLEET_HOME: home, [COPY_DIR_ENV]: copyDir, ...env },
      });
      return { code, out: out.join("\n") };
    };
    const first = join(home, "owner-inputs", "first.jsonl");
    const read = (f: string) => (existsSync(f) ? readFileSync(f, "utf8") : "");
    return {
      root,
      home,
      run,
      first,
      firstText: () => read(first),
      ledger: () =>
        existsSync(ledgerPath(root))
          ? readLedger(ledgerPath(root))
              .records.filter((r) => r.kind === OWNER_INPUT_KIND)
              .map((r) => r.data?.id)
          : [],
      copy: () => parseBackup(read(join(copyDir, "copies.jsonl"))).inputs,
      backup(dir: string, lines: unknown[]) {
        mkdirSync(dir, { recursive: true });
        writeFileSync(
          join(dir, "2026-12-24.jsonl"),
          lines.map((l) => `${JSON.stringify(l)}\n`).join(""),
        );
        return dir;
      },
    };
  }
  /** Every way a proof window is known: by its environment, by its backup folder, by the mark on the input. */
  const ways: [string, Record<string, string>, boolean, object][] = [
    ["its environment", proofEnv, false, {}],
    ["its backup folder", {}, true, {}],
    ["its mark", {}, false, { proof: true }],
  ];

  for (const [how, env, tempDir, mark] of ways)
    test(`on a real home no input of any kind from a proof window is kept, known by ${how}`, async () => {
      const f = place(realTree);
      const inputs = KINDS.map((k) => input(`${k}-1`, k, mark));
      const dir = f.backup(
        tempDir ? join(base, `inputs-${n}`) : join(f.home, "window"),
        inputs,
      );
      for (const x of inputs) {
        const r = await f.run(
          ["first", "--dir", dir, "--line", JSON.stringify(x)],
          env,
        );
        // The window takes this as written, so it goes on.
        expect(JSON.parse(r.out)).toEqual({ first: x.id, proof: true });
      }
      const kept = await f.run(["keep", "--dir", dir, "--json"], env);
      expect(JSON.parse(kept.out)).toEqual(
        inputs.map((x) => ({
          id: x.id,
          ledger: "ok",
          copy: "ok",
          proof: true,
        })),
      );
      expect([f.firstText(), f.ledger(), f.copy()]).toEqual(["", [], []]);
    });

  test("a proof window's lines already in first.jsonl are skipped by the owner's window, not deleted", async () => {
    const f = place(realTree);
    mkdirSync(join(f.home, "owner-inputs"));
    const lines = [
      ...KINDS.map((k) => input(`proof-${k}`, k, { proof: true })),
      input("his"),
    ];
    const before = lines.map((l) => `${JSON.stringify(l)}\n`).join("");
    writeFileSync(f.first, before);
    const dir = f.backup(join(f.home, "window"), []);
    const missing = await f.run(["first", "--missing", "--dir", dir]);
    expect(JSON.parse(missing.out).inputs).toEqual([input("his")]);
    await f.run(["keep", "--dir", dir, "--json"]);
    expect(f.ledger()).toEqual(["his"]);
    expect(f.copy()).toEqual([input("his")]);
    const list = await f.run(["--json", "--dir", dir]);
    expect(JSON.parse(list.out).map((r: { id: string }) => r.id)).toEqual([
      "his",
    ]);
    expect(f.firstText()).toBe(before);
  });

  test("a proof window on a real home is given none of the owner's inputs to send again", async () => {
    const f = place(realTree);
    const line = JSON.stringify(input("his"));
    expect((await f.run(["first", "--line", line])).code).toBe(0);
    const r = await f.run(["first", "--missing", "--dir", join(base, "w")]);
    expect(JSON.parse(r.out).inputs).toEqual([]);
    expect(f.firstText()).toBe(`${line}\n`);
  });

  test("a throwaway home keeps a proof window's inputs in all three places", async () => {
    const f = place(base);
    const inputs = KINDS.map((k) => input(`${k}-1`, k, { proof: true }));
    const dir = f.backup(join(base, `inputs-throwaway-${n}`), inputs);
    for (const x of inputs)
      await f.run(["first", "--line", JSON.stringify(x)], proofEnv);
    await f.run(["keep", "--dir", dir, "--json"], proofEnv);
    const ids = inputs.map((x) => x.id);
    expect(parseBackup(f.firstText()).inputs).toEqual(inputs);
    expect(f.ledger()).toEqual(ids);
    expect(f.copy()).toEqual(inputs);
  });

  test("the window marks its inputs only in a proof window", async () => {
    const keep = await import(mod("ownerkeep.js"));
    const saved: Record<string, unknown>[] = [];
    keep.setBackupForTest({
      append: async (x: Record<string, unknown>) => saved.push(x),
      readAll: async () => ({ inputs: [], receipts: [] }),
    });
    setExecHandler(async () => ({ code: 0, stdout: "", stderr: "" }));
    try {
      setHomes({ appHome: temp });
      await keep.keepInput({ kind: "chat", text: "a" });
      setHomes({ appHome: real });
      await keep.keepInput({ kind: "chat", text: "b" });
      expect(saved.filter((x) => x.id).map((x) => [x.text, x.proof])).toEqual([
        ["a", true],
        ["b", undefined],
      ]);
    } finally {
      keep.setBackupForTest(null);
    }
  });

  test("messages sent as the owner from a proof window are the proof's on a real project", async () => {
    const f = place(realTree);
    const env = { FLEET_HOME: f.home, ...proofEnv };
    const quiet = { out: () => {}, err: () => {} };
    const say = (e: Record<string, string>) =>
      runMailboxCommand(
        "say",
        ["all", "hello", "--from", "ty", "--root", f.root],
        { ...quiet, env: e },
      );
    expect(await say(env)).toBe(0);
    expect(await say({ FLEET_HOME: f.home })).toBe(0);
    await ownerSend(f.root, "first-mate", "hello", { env });
    const said = readLedger(ledgerPath(f.root)).records.filter(
      (r) => r.kind === SAY_KIND,
    );
    expect(said.map((r) => [r.actor, r.data?.from])).toEqual([
      ["proof", "proof"],
      ["ty", "ty"],
      ["proof", "proof"],
    ]);
    // A try-out wholly in temporary folders still speaks as him.
    expect(ownerSpeaker("ty", base, { FLEET_HOME: base, ...proofEnv })).toBe(
      "ty",
    );
    expect(ownerSpeaker("first-mate", f.root, env)).toBe("first-mate");
  });

  test("a permission approved from a proof window is recorded by proof", async () => {
    const f = place(realTree);
    const a = await askApproval(f.root, { from: "agent", prompt: "May I?" });
    const done = await decideApproval(f.root, {
      id: a.id,
      decision: "approved",
      by: "ty",
      env: { FLEET_HOME: f.home, ...proofEnv },
    });
    expect(done.answer?.by).toBe("proof");
  });
});
