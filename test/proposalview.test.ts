// A project's proposal on the Plan page (task P36.SS8.SH1.T1): drawn on Breakdown and Map, marked "not the plan yet",
// with Approve. The proposal is read and approved by the real commands, on throwaway fleet homes and repositories.
import { afterAll, afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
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
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { writeSpacedockRegistry } from "../src/fleet-home.ts";
import { requirePlan } from "../src/plan-store.ts";
import type { Proposal } from "../src/project-proposal.ts";
import { writeProposal } from "../src/project-proposal-store.ts";
import {
  type RecordedElement,
  type RecordedOp,
  setRecordElements,
} from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
const load = (f: string): Promise<any> =>
  import(
    pathToFileURL(join(import.meta.dir, "..", "mods", "fleet-view", f)).href
  );
const view = await load("proposalview.js");
const { T } = await load("tokens.js");

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-propview-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const savedHome = process.env.FLEET_HOME;
afterEach(() => {
  if (savedHome === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = savedHome;
  delete process.env.FLEET_COMMANDER_TASK;
  view.resetProposals();
});

const sure = (title: string) => ({ title, from: [`${title}.ts`], sure: true });
const done = (title: string) => ({ ...sure(title), date: "2026-03-04" });
const sample: Proposal = {
  areas: [
    {
      ...sure("Checkout — é ✓"),
      features: [
        {
          ...sure("Card payment"),
          state: "there",
          done: [done("Take a card")],
          left: [
            {
              title: "Say why a card was refused",
              from: ["card.ts:88"],
              sure: false,
              why: "the note may be old",
            },
          ],
        },
      ],
    },
    {
      ...sure("Reports"),
      features: [
        {
          ...sure("Monthly sales"),
          state: "there",
          done: [done("Total a month")],
          left: [],
        },
      ],
    },
  ],
};

let n = 0;
function machine() {
  const home = join(base, `m${n}`, "home");
  const dir = join(base, `m${n++}`, "demo");
  mkdirSync(home, { recursive: true });
  mkdirSync(dir);
  const git = (...a: string[]) => spawnSync("git", ["-C", dir, ...a]);
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.invalid");
  git("config", "user.name", "t");
  git("config", "commit.gpgsign", "false");
  writeFileSync(join(dir, ".gitignore"), "/.fleet/\n");
  git("add", ".");
  git("commit", "-q", "-m", "first");
  process.env.FLEET_HOME = home;
  commission(dir);
  writeSpacedockRegistry(home, [{ name: "demo", path: dir }]);
  return { home, dir };
}

/** fleetctl as the window runs it: { ok, out, err }. */
async function fleetctl(argv: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(
    argv,
    (l) => out.push(l),
    (l) => err.push(l),
  );
  return { ok: code === 0, out: out.join("\n"), err: err.join("\n") };
}
const ctxOf = (dir: string) => ({
  key: `local|${dir}`,
  fleet: "local",
  root: dir,
  name: "demo",
});

test("the mark is the one Approve writes", () => {
  for (const s of ["", "abc", "é ✓ 𝄞", "x".repeat(200)])
    expect(view.sha256(s)).toBe(createHash("sha256").update(s).digest("hex"));
});

test("the proposal waits, is drawn as Approve will write it, and is gone once approved", async () => {
  const m = machine();
  const ctx = ctxOf(m.dir);
  await writeProposal(m.dir, sample, { machine: "laptop" });

  const before = await view.readProposalState(ctx, fleetctl);
  expect(before.err).toBeNull();
  expect(before.approved).toBe(false);
  const drawn = view.proposalItems(before.proposal);
  const status = (title: string) =>
    drawn.find((i: { title: string }) => i.title === title).status;
  expect(status("Reports")).toBe("done");
  expect(status("Checkout — é ✓")).not.toBe("done");

  expect((await fleetctl(["project", "proposal", "approve", m.dir])).err).toBe(
    "",
  );
  const plan = requirePlan(m.dir).items;
  const shape = (
    list: { id: string; level: string; title: string; status: string }[],
  ) => list.map((i) => [i.id, i.level, i.title, i.status]).sort();
  expect(shape(drawn)).toEqual(shape(plan));

  const after = await view.readProposalState(ctx, fleetctl);
  expect(after.approved).toBe(true);
  // The plan's own rows come with it, to stand in while the page still reads the plan from before.
  expect(shape(after.rows)).toEqual(shape(plan));
});

test("an idle page with no proposal makes no plan read, nor one whose proposal is approved", async () => {
  const m = machine();
  const asked: string[] = [];
  const run = (argv: string[]) => {
    asked.push(argv.slice(0, 2).join(" "));
    return fleetctl(argv);
  };
  await view.readProposalState(ctxOf(m.dir), run);
  expect(asked).toEqual(["project proposal"]);

  await writeProposal(m.dir, sample, { machine: "laptop" });
  const mark = view.proposalMark(sample);
  // Known from an earlier read, or said by the page's own rows.
  asked.length = 0;
  await view.readProposalState(ctxOf(m.dir), run, [], mark);
  await view.readProposalState(ctxOf(m.dir), run, [
    { detail: { proposal_approved: mark } },
  ]);
  expect(asked).toEqual(["project proposal", "project proposal"]);
  // While it stands the plan is read.
  asked.length = 0;
  await view.readProposalState(ctxOf(m.dir), run);
  expect(asked).toEqual(["project proposal", "plan list"]);
});

test("a running scan is said, and a project with no proposal has none", async () => {
  const m = machine();
  const add = async (...a: string[]) =>
    expect((await fleetctl(["plan", "add", ...a, "--root", m.dir])).err).toBe(
      "",
    );
  const empty = await view.readProposalState(ctxOf(m.dir), fleetctl);
  expect(empty).toEqual({ proposal: null, approved: false, err: null });
  expect((await fleetctl(["plan", "init", "--root", m.dir])).err).toBe("");
  await add("--level", "epic", "--title", "Registering", "--id", "P1");
  await add("--level", "feature", "--title", "Scan", "--parent", "P1");
  await add("--level", "sprint", "--title", "Scan", "--parent", "P1.SS1");
  await add(
    ...["--level", "task", "--title", "Scan demo", "--parent", "P1.SS1.SH1"],
    ...["--status", "doing"],
  );
  const rows = requirePlan(m.dir).items;
  expect(view.scanOf(rows)).toEqual({ is: "running" });
  // Read level by level, a Task not on show has no title.
  expect(
    view.scanOf(
      rows.map(({ title, ...x }) => (x.level === "task" ? x : { ...x, title })),
    ),
  ).toEqual({ is: "running" });
});

/** A page's rows with the scan's Mission in this state. */
const scanned = (status: string, why?: string) => [
  { id: "P1", level: "epic", parent: null, title: "Registering" },
  {
    id: "T",
    level: "task",
    parent: "P1",
    title: "Scan demo",
    status,
    blocked_reason: why,
  },
];

// ---- what the page draws
const ops = (e: unknown): RecordedOp[] =>
  (e as RecordedElement | undefined)?.__ops ?? [];
const kids = (e: unknown): unknown[] =>
  ops(e)
    .filter(([name]) => name === "child" || name === "children")
    .flatMap(([name, a]) =>
      name === "children" ? (a[0] as unknown[]) : [a[0]],
    );
const words = (e: unknown): string[] =>
  typeof e === "string" ? [e] : kids(e).flatMap(words);

/** The view's answer for a state read a moment ago, so nothing is read again. */
function drawn(read: object, tree: object[] = []) {
  setRecordElements(true);
  const proposal = (read as { proposal?: Proposal }).proposal;
  (
    globalThis as unknown as { __fvProposals: Map<string, object> }
  ).__fvProposals.set("k", {
    at: Date.now(),
    busy: false,
    read,
    approving: false,
    failed: null,
    settle: 0,
    items: proposal ? view.proposalItems(proposal) : null,
    sign: "",
  });
  const a = {
    spacedock: true,
    key: "sd|demo",
    project: "demo",
    ctx: { key: "k", fleet: "local", root: "/x" },
  };
  const theme = new Proxy({}, { get: () => "#000000" });
  const got = view.proposalFor({}, theme, {}, a, tree);
  if (!got) return null;
  const lines = got.lines("map", () => {});
  const said = lines.flatMap(words).join("\n");
  const button = got.button();
  setRecordElements(false);
  return { got, said, button };
}

test("a waiting proposal is marked and offers Approve; an approved one shows nothing", () => {
  expect(T).toBeDefined();
  const waiting = drawn(
    { proposal: sample, approved: false, err: null },
    scanned("review"),
  );
  expect(waiting?.said).toContain(view.PROPOSAL_WORDS);
  expect(waiting?.said).toContain("See it as a list");
  expect(waiting?.got.waits).toBe(true);
  expect(waiting?.button).not.toBeNull();
  expect(waiting?.got.items.length).toBeGreaterThan(0);
  expect(drawn({ proposal: sample, approved: true, err: null })).toBeNull();
});

test("a scan that runs, stopped or kept no proposal says so", () => {
  const none = { proposal: null, approved: false, err: null };
  expect(drawn(none, scanned("doing"))?.said).toContain(
    "The scan of demo is running",
  );
  expect(drawn(none, scanned("blocked", "no answer"))?.said).toContain(
    "no answer",
  );
  expect(drawn(none, scanned("review"))?.said).toContain(
    "No proposal of it is kept",
  );
  // Long after, in a plan with its own Planets, the old scan is not news.
  expect(
    drawn(none, [
      ...scanned("review"),
      { level: "epic", title: "Core", id: "P2" },
    ]),
  ).toBeNull();
});
