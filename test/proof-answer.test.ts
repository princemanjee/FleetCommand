// Task P30.SS1.SH1.T21 (fix plan G4): an answer made from a proof or test window (its own Herdr home or core) is
// recorded `by: proof`, never as the Fleet Admiral's, wakes nobody and stays out of the real owner-input store.
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { answerWakePass } from "../src/answer-wakes.ts";
import { commission } from "../src/commission.ts";
import { addHold, runAnswerCommand } from "../src/hold.ts";
import { keptOutAsProof } from "../src/owner-inputs.ts";
import {
  type Plan,
  type PlanItem,
  planPath,
  readPlan,
} from "../src/plan-store.ts";
import { fromProofWindow, temporaryFolder } from "../src/proof-source.ts";
import { setHomes } from "./herdr-mod-mock.ts";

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
  const input = { id: "a", at: "2026-12-23T10:00:00.000Z", text: "A" };
  test("a proof window's answer is kept only in a store that is itself throwaway", () => {
    const dir = join(base, "inputs");
    const answer = { ...input, kind: "decision" };
    const realStore = "/Users/someone/Code/FleetCommand";
    expect(keptOutAsProof(answer, dir, base, realStore)).toBe(true);
    expect(keptOutAsProof(answer, dir, realStore, undefined)).toBe(true);
    expect(keptOutAsProof(answer, dir, base, base)).toBe(false);
    expect(keptOutAsProof(answer, "/Users/someone/b", base, realStore)).toBe(
      false,
    );
    expect(
      keptOutAsProof({ ...input, kind: "chat" }, dir, base, realStore),
    ).toBe(false);
  });
});
