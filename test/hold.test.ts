import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { registerSpacedock } from "../src/fleet-home.ts";
import { acceptItem, type Plan, planPath } from "../src/plan-store.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-hold-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const fleetHome = join(base, "home");
const repo = join(base, "repo");
mkdirSync(repo);
spawnSync("git", ["init", "-q"], { cwd: repo });
commission(repo, { fleetHome });

const T = "P1.SS1.SH1.T1";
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
const root = ["--root", repo];

describe("held tasks", () => {
  test("hold, bearings, completion refused, answer releases", async () => {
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
        {
          id: "P1",
          level: "epic",
          parent: null,
          title: "e",
          status: "doing",
          desc: "",
        },
        {
          id: "P1.SS1",
          level: "feature",
          parent: "P1",
          title: "f",
          status: "doing",
          desc: "",
        },
        {
          id: "P1.SS1.SH1",
          level: "sprint",
          parent: "P1.SS1",
          title: "s",
          status: "doing",
          desc: "",
        },
        {
          id: T,
          level: "task",
          parent: "P1.SS1.SH1",
          title: "Build it",
          status: "doing",
          desc: "",
          ref: 1,
          after: [],
          priority: "normal",
        },
      ],
    };
    mkdirSync(join(repo, ".fleet", "ledger"), { recursive: true });
    await Bun.write(planPath(repo), `${JSON.stringify(plan, null, 1)}\n`);
    process.env.FLEET_HOME = fleetHome;
    registerSpacedock({ fleetHome, spacedock: { name: "repo", path: repo } });

    const held = await run(
      "hold",
      T,
      ...root,
      "--prompt",
      "Which store?",
      "--option",
      "sqlite",
      "--option",
      "files",
      "--reasons",
      "one file, no server",
    );
    expect(held.code).toBe(0);
    const id = `${T}.D1`;

    const b = await run("bearings", "--json");
    expect(b.code).toBe(0);
    const j = JSON.parse(b.out);
    expect(j.decisions).toHaveLength(1);
    expect(j.decisions[0].spacedock).toBe("repo");
    expect(j.decisions[0].holds[0]).toMatchObject({
      id,
      prompt: "Which store?",
      options: ["sqlite", "files"],
      reasons: "one file, no server",
      state: "open",
      gates: { id: T, title: "Build it", status: "doing" },
    });

    for (const cmd of [
      ["task", "done", T],
      ["plan", "set", T, "--status", "done"],
      ["plan", "done", id],
    ]) {
      const r = await run(
        cmd[0] as string,
        cmd[1] as string,
        cmd[2] as string,
        ...cmd.slice(3),
        ...root,
      );
      expect(r.code).toBe(1);
      expect(r.err).toContain("held for the Fleet Admiral");
    }

    const d = await run("hold", "defer", id, "--until", "2999-01-01", ...root);
    expect(d.code).toBe(0);
    const bd = JSON.parse((await run("bearings", "--json")).out);
    expect(bd.decisions[0].holds[0]).toMatchObject({
      state: "deferred",
      until: "2999-01-01",
    });
    expect((await run("task", "done", T, ...root)).code).toBe(1);
    expect(
      (await run("hold", "defer", id, "--until", "2999-02-30", ...root)).code,
    ).toBe(1);

    expect(
      (
        await run(
          "hold",
          "answer",
          id,
          "--option",
          "nope",
          "--words",
          "x",
          ...root,
        )
      ).code,
    ).toBe(1);
    const words = '  "files", obviously —  keep it simple.  ';
    const a = await run(
      "hold",
      "answer",
      id,
      "--option",
      "2",
      "--words",
      words,
      ...root,
    );
    expect(a.code).toBe(0);
    const stored = JSON.parse(readFileSync(planPath(repo), "utf8")) as Plan;
    const item = stored.items.find((i) => i.id === id);
    expect(item?.status).toBe("done");
    expect(item?.hold?.state).toBe("answered");
    expect(item?.hold?.answer?.option).toBe("files");
    expect(item?.hold?.answer?.words).toBe(words);

    expect(JSON.parse((await run("bearings", "--json")).out).decisions).toEqual(
      [],
    );
    expect(
      (
        await run(
          "hold",
          "answer",
          id,
          "--option",
          "1",
          "--words",
          "x",
          ...root,
        )
      ).code,
    ).toBe(1);
    // The owner's acceptance comes first (working slice, ticket 10).
    await acceptItem(repo, T, "accepted for the test");
    const done = await run("task", "done", T, ...root);
    expect(done.code).toBe(0);
  });

  test("a hold needs a prompt, an option and reasons", async () => {
    expect((await run("hold", T, ...root, "--prompt", "q")).code).toBe(1);
    expect(
      (
        await run(
          "hold",
          "nope",
          ...root,
          "--prompt",
          "q",
          "--option",
          "a",
          "--reasons",
          "r",
        )
      ).code,
    ).toBe(1);
  });
});
