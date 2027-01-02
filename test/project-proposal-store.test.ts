// A proposal kept, shown and changed by `fleetctl project proposal`, and carried to another machine
// (task P36.SS6.SH1.T1). Every command goes through main(), against throwaway fleet homes and repositories.
import {
  afterAll,
  afterEach,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/cli.ts";
import { writeSpacedockRegistry } from "../src/fleet-home.ts";
import { folderSide, shareWithOther } from "../src/private-share.ts";
import { writeProposal } from "../src/project-proposal-store.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-proposal-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const saved = {
  home: process.env.FLEET_HOME,
  visibility: process.env.FLEETCTL_REPO_VISIBILITY,
};
afterEach(() => {
  restore("FLEET_HOME", saved.home);
  restore("FLEETCTL_REPO_VISIBILITY", saved.visibility);
});
function restore(key: string, value: string | undefined): void {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

const gitEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.invalid",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.invalid",
};
function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
    env: gitEnv,
  });
  if (r.status !== 0)
    throw new Error(`git ${args.join(" ")}: ${r.stderr || r.stdout}`);
  return r.stdout.trim();
}

const sure = (title: string) => ({ title, from: [`${title}.ts`], sure: true });
const done = (title: string) => ({ ...sure(title), date: "2026-03-04" });

function sample() {
  return {
    areas: [
      {
        ...sure("Checkout"),
        features: [
          {
            ...sure("Card payment"),
            state: "there" as const,
            done: [done("Take a card")],
            left: [
              {
                title: "Say why a card was refused",
                from: ["card.ts:88"],
                sure: false,
                why: "the note may be old",
              },
              sure("Retry a failed card"),
            ],
          },
          {
            ...sure("Gift cards"),
            state: "new" as const,
            done: [],
            left: [sure("Pay with a gift card")],
          },
        ],
      },
      {
        ...sure("Reports"),
        features: [
          {
            ...sure("Monthly sales"),
            state: "new" as const,
            done: [],
            left: [sure("Total a month")],
          },
        ],
      },
    ],
  };
}

let n = 0;
/** A throwaway machine: its own fleet home, and its own repository registered there as "demo". */
function machine(from?: string): { home: string; dir: string } {
  const root = join(base, `m${n++}`);
  const home = join(root, "home");
  const dir = join(root, "demo");
  mkdirSync(home, { recursive: true });
  if (from === undefined) {
    mkdirSync(dir);
    git(dir, "init", "-q", "-b", "main");
    writeFileSync(join(dir, ".gitignore"), "/.fleet/\n");
    writeFileSync(join(dir, "README.md"), "demo\n");
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "first");
  } else git(root, "clone", "-q", from, dir);
  mkdirSync(join(dir, ".fleet"), { recursive: true });
  writeSpacedockRegistry(home, [{ name: "demo", path: dir }]);
  return { home, dir };
}

async function run(
  m: { home: string },
  ...args: string[]
): Promise<{ code: number; out: string; err: string }> {
  process.env.FLEET_HOME = m.home;
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(
    ["project", "proposal", ...args],
    (l) => out.push(l),
    (l) => err.push(l),
  );
  return { code, out: out.join("\n"), err: err.join("\n") };
}

async function ok(m: { home: string }, ...args: string[]): Promise<string> {
  const r = await run(m, ...args);
  expect(r.err).toBe("");
  expect(r.code).toBe(0);
  return r.out;
}

async function stored(m: { home: string; dir: string }, name = "laptop") {
  process.env.FLEET_HOME = m.home;
  await writeProposal(m.dir, sample(), { machine: name });
}

const json = async (m: { home: string }) =>
  JSON.parse(await ok(m, "show", "demo", "--json"));

describe("show", () => {
  test("prints the three lists, and --json gives the same", async () => {
    const m = machine();
    await stored(m);
    const text = await ok(m, "show", "demo");
    const [there, rest] = text.split("\nWhat is done\n");
    const [finished, left] = (rest as string).split("\nWhat is left\n");
    expect(there).toContain("What is there");
    expect(there).toContain("1 Checkout");
    expect(there).toContain("1.1 Card payment");
    expect(there).toContain("1.2 Gift cards (not there yet)");
    expect(finished).toContain("1.1.d1 Take a card (2026-03-04)");
    expect(left).toContain("1.1.l1 Say why a card was refused");
    expect(left).toContain("not sure: the note may be old");
    expect(left).toContain("2.1.l1 Total a month");
    expect(await json(m)).toEqual(sample());
  });

  test("a project with no proposal, and a name that is no project, are said", async () => {
    const m = machine();
    expect(await run(m, "show", "demo")).toMatchObject({
      code: 1,
      err: expect.stringContaining("no proposal"),
    });
    expect(await run(m, "show", "nothing")).toMatchObject({
      code: 1,
      err: expect.stringContaining("no project named nothing"),
    });
  });
});

describe("set", () => {
  test("rename an area, drop a Mission and move one to another feature", async () => {
    const m = machine();
    await stored(m);
    await ok(m, "set", "demo", "rename", "1", "Till");
    await ok(m, "set", "demo", "drop", "1.1.l2");
    await ok(m, "set", "demo", "move", "1.1.l1", "1.2");
    const p = await json(m);
    expect(p.areas[0].title).toBe("Till");
    expect(p.areas[0].features[0].left).toEqual([]);
    expect(
      p.areas[0].features[1].left.map((w: { title: string }) => w.title),
    ).toEqual(["Pay with a gift card", "Say why a card was refused"]);
    const text = await ok(m, "show", "demo");
    expect(text).toContain("1 Till");
    expect(text).not.toContain("Retry a failed card");
    expect(text).toContain("1.2.l2 Say why a card was refused");
  });

  test("add work, a feature and an area, each sourced as not known unless said", async () => {
    const m = machine();
    await stored(m);
    const task = process.env.FLEET_COMMANDER_TASK;
    delete process.env.FLEET_COMMANDER_TASK;
    try {
      await ok(m, "set", "demo", "add", "left", "1.2", "Print a gift card");
      await ok(
        m,
        "set",
        "demo",
        "add",
        "done",
        "1.2",
        "Draw a card",
        "--date",
        "2026-05-06",
        "--from",
        "commit abc",
      );
      await ok(
        m,
        "set",
        "demo",
        "add",
        "feature",
        "2",
        "Yearly sales",
        "--left",
        "Total a year",
      );
      await ok(
        m,
        "set",
        "demo",
        "add",
        "area",
        "Accounts",
        "--feature",
        "Sign in",
        "--left",
        "Ask a password",
      );
    } finally {
      restore("FLEET_COMMANDER_TASK", task);
    }
    const p = await json(m);
    const gift = p.areas[0].features[1];
    expect(gift.state).toBe("there");
    expect(gift.left[1]).toEqual({
      title: "Print a gift card",
      from: ["added by not known"],
      sure: true,
    });
    expect(gift.done[0]).toEqual({
      title: "Draw a card",
      date: "2026-05-06",
      from: ["commit abc"],
      sure: true,
    });
    expect(p.areas[1].features[1]).toMatchObject({
      title: "Yearly sales",
      state: "new",
    });
    expect(p.areas[2].features[0].left[0].title).toBe("Ask a password");
  });

  test("merge two areas, two features and two Missions", async () => {
    const m = machine();
    await stored(m);
    await ok(m, "set", "demo", "merge", "1.1.l2", "1.1.l1");
    await ok(m, "set", "demo", "merge", "1.2", "1.1");
    await ok(m, "set", "demo", "merge", "2", "1");
    const p = await json(m);
    expect(p.areas.map((a: { title: string }) => a.title)).toEqual([
      "Checkout",
    ]);
    const [card, sales] = p.areas[0].features;
    expect(sales.title).toBe("Monthly sales");
    expect(card.left.map((w: { title: string }) => w.title)).toEqual([
      "Say why a card was refused",
      "Pay with a gift card",
    ]);
    expect(card.left[0]).toMatchObject({
      from: ["card.ts:88", "Retry a failed card.ts"],
      sure: false,
    });
  });

  test("split a feature, an area and a Mission", async () => {
    const m = machine();
    await stored(m);
    await ok(
      m,
      "set",
      "demo",
      "split",
      "1.1",
      "Refused cards",
      "--take",
      "1.1.l1",
      "--take",
      "1.1.l2",
    );
    await ok(m, "set", "demo", "split", "1", "Gifts", "--take", "1.3");
    await ok(m, "set", "demo", "split", "3.1.l1", "Total a quarter");
    const p = await json(m);
    expect(p.areas.map((a: { title: string }) => a.title)).toEqual([
      "Checkout",
      "Gifts",
      "Reports",
    ]);
    expect(
      p.areas[0].features.map((f: { title: string; state: string }) => [
        f.title,
        f.state,
      ]),
    ).toEqual([
      ["Card payment", "there"],
      ["Refused cards", "new"],
    ]);
    expect(p.areas[1].features[0].title).toBe("Gift cards");
    expect(
      p.areas[2].features[0].left.map((w: { title: string }) => w.title),
    ).toEqual(["Total a month", "Total a quarter"]);
  });

  test("a change the check refuses is not made", async () => {
    const m = machine();
    await stored(m);
    const before = await json(m);
    for (const [args, words] of [
      [["drop", "1.2.l1"], 'feature "Gift cards" has nothing under it'],
      [["drop", "1.1.d1"], 'feature "Card payment" is there'],
      [["rename", "1", ""], "title"],
      [["drop", "9"], "there is no 9"],
      [["move", "1", "2"], "cannot be moved"],
      [["merge", "1.1", "2"], "the same kind"],
      [["merge", "1", "1"], "itself"],
      [["split", "1", "Other"], "--take"],
      [["split", "1", "Other", "--take", "2.1"], "2.1 is not under 1"],
      [["paint", "1"], "Usage"],
    ] as const) {
      const r = await run(m, "set", "demo", ...args);
      expect(r.code).toBe(1);
      expect(r.err).toContain(words);
    }
    expect(await json(m)).toEqual(before);
  });
});

describe("travel", () => {
  test("a second machine shows the same proposal and git has nothing to commit", async () => {
    process.env.FLEETCTL_REPO_VISIBILITY = "public";
    const mac = machine();
    const pc = machine(mac.dir);
    await stored(mac, "mac");
    await ok(mac, "set", "demo", "rename", "1", "Till");
    expect(git(mac.dir, "status", "--porcelain")).toBe("");

    process.env.FLEET_HOME = mac.home;
    const r = await shareWithOther(mac.dir, folderSide(pc.dir), {
      machine: "mac",
    });
    expect(r.line).toContain("proposal");
    expect(await ok(pc, "show", "demo")).toBe(await ok(mac, "show", "demo"));
    expect(git(mac.dir, "status", "--porcelain")).toBe("");
    expect(git(pc.dir, "status", "--porcelain")).toBe("");

    // Changed there, it comes back; and the newer copy is not written over by the older.
    process.env.FLEET_HOME = pc.home;
    await ok(pc, "set", "demo", "drop", "2");
    process.env.FLEET_HOME = mac.home;
    await shareWithOther(mac.dir, folderSide(pc.dir), { machine: "mac" });
    expect(
      (await json(mac)).areas.map((a: { title: string }) => a.title),
    ).toEqual(["Till"]);
    expect((await json(pc)).areas).toHaveLength(1);
  });

  test("changed on both: the later is shown, the other is kept and said", async () => {
    process.env.FLEETCTL_REPO_VISIBILITY = "public";
    const mac = machine();
    const pc = machine(mac.dir);
    process.env.FLEET_HOME = mac.home;
    await writeProposal(mac.dir, sample(), {
      machine: "mac",
      now: "2027-01-01T01:00:00Z",
    });
    await shareWithOther(mac.dir, folderSide(pc.dir), { machine: "mac" });
    const renamed = (title: string) => {
      const p = sample();
      (p.areas[0] as { title: string }).title = title;
      return p;
    };
    await writeProposal(mac.dir, renamed("Mac's"), {
      machine: "mac",
      now: "2027-01-01T02:00:00Z",
    });
    process.env.FLEET_HOME = pc.home;
    await writeProposal(pc.dir, renamed("PC's"), {
      machine: "pc",
      now: "2027-01-01T03:00:00Z",
    });
    process.env.FLEET_HOME = mac.home;
    await shareWithOther(mac.dir, folderSide(pc.dir), { machine: "mac" });

    for (const m of [mac, pc]) {
      const text = await ok(m, "show", "demo");
      expect(text).toContain("1 PC's");
      expect(text).toContain("also changed on mac");
    }
    expect(
      readFileSync(
        join(mac.dir, ".fleet-plan", "proposal", "mac.json"),
        "utf8",
      ),
    ).toContain("Mac's");
  });

  test("a private repository carries it by git, and machines that both changed it do not conflict", async () => {
    process.env.FLEETCTL_REPO_VISIBILITY = "private";
    const mac = machine();
    const pc = machine(mac.dir);
    const commit = (m: { dir: string }) => {
      git(m.dir, "add", "-A", ".fleet-plan");
      git(m.dir, "commit", "-q", "-m", "Plan: shared");
    };
    process.env.FLEET_HOME = mac.home;
    await writeProposal(mac.dir, sample(), { machine: "mac" });
    commit(mac);
    git(pc.dir, "pull", "-q", "origin", "main");
    expect(await json(pc)).toEqual(sample());
    await ok(pc, "set", "demo", "drop", "2");
    await writeProposal(mac.dir, sample(), { machine: "mac" });
    commit(pc);
    commit(mac);
    git(pc.dir, "pull", "-q", "--no-rebase", "--no-edit", "origin", "main");
    expect(git(pc.dir, "status", "--porcelain")).toBe("");
    // The Mac's and the PC's own files, side by side.
    expect(readdirSync(join(pc.dir, ".fleet-plan", "proposal"))).toHaveLength(
      2,
    );
  });

  test("a copy there that cannot be read is left as it is", async () => {
    process.env.FLEETCTL_REPO_VISIBILITY = "public";
    const mac = machine();
    const pc = machine(mac.dir);
    await stored(mac, "mac");
    mkdirSync(join(pc.dir, ".fleet-plan", "proposal"), { recursive: true });
    const file = join(pc.dir, ".fleet-plan", "proposal", "mac.json");
    writeFileSync(file, "not a proposal");
    process.env.FLEET_HOME = mac.home;
    const r = await shareWithOther(mac.dir, folderSide(pc.dir), {
      machine: "mac",
    });
    expect(r.line).toContain("could not be read");
    expect(readFileSync(file, "utf8")).toBe("not a proposal");
  });
});
