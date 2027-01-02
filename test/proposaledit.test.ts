// Editing a proposal on the Plan page (task P36.SS9.SH1.T1): every change the window makes is run through the real
// `project proposal set` on throwaway fleet homes and repositories, and read back with `show --json`.
import { afterAll, afterEach, expect, setDefaultTimeout, test } from "bun:test";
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
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { writeSpacedockRegistry } from "../src/fleet-home.ts";
import type { Proposal } from "../src/project-proposal.ts";
import { writeProposal } from "../src/project-proposal-store.ts";
import {
  type RecordedElement,
  type RecordedOp,
  setRecordElements,
} from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
type Any = any;
const load = (f: string): Promise<Any> =>
  import(
    pathToFileURL(join(import.meta.dir, "..", "mods", "fleet-view", f)).href
  );
const edit = await load("proposaledit.js");
const view = await load("proposalview.js");

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-propedit-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const savedHome = process.env.FLEET_HOME;
afterEach(() => {
  if (savedHome === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = savedHome;
  setRecordElements(false);
  view.resetProposals();
  delete (globalThis as Any).__fvArt;
});

const sure = (title: string) => ({ title, from: [`${title}.ts`], sure: true });
const done = (title: string) => ({ ...sure(title), date: "2026-03-04" });
const unsure = {
  title: "Say why a card was refused",
  from: ["card.ts:88", "issue #12"],
  sure: false,
  why: "the note may be old",
};
const sample: Proposal = {
  areas: [
    {
      ...sure("Checkout"),
      features: [
        {
          ...sure("Card payment"),
          state: "there",
          done: [done("Take a card"), done("Refund a card")],
          left: [unsure],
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
async function machine() {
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
  await writeProposal(dir, sample, { machine: "laptop" });
  return dir;
}
async function run(argv: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(
    argv,
    (l) => out.push(l),
    (l) => err.push(l),
  );
  return { ok: code === 0, out: out.join("\n"), err: err.join("\n") };
}
const show = async (dir: string): Promise<Proposal> =>
  JSON.parse((await run(["project", "proposal", "show", dir, "--json"])).out);
const titles = (p: Proposal) =>
  edit.entries(p).map((x: Any) => `${x.ref} ${x.entry.title}`);
/** Makes `change` on what is shown now, and gives the proposal after it. */
async function change(dir: string, c: object) {
  const got = await edit.applyChange(dir, c, await show(dir), run);
  expect(got).toEqual({ ok: true, err: null });
  return show(dir);
}

test("rename, drop, move, merge, split and add are what `show` then says", async () => {
  const dir = await machine();
  let p = await change(dir, { op: "rename", ref: "1", title: "Till" });
  expect(p.areas[0]?.title).toBe("Till");
  p = await change(dir, { op: "drop", ref: "1.1.l1" });
  expect(titles(p)).not.toContain("1.1.l1 Say why a card was refused");
  p = await change(dir, { op: "move", ref: "1.1.d1", to: "2.1" });
  expect(titles(p)).toContain("2.1.d2 Take a card");
  p = await change(dir, {
    op: "split",
    ref: "2.1",
    title: "Card history",
    take: ["2.1.d2"],
  });
  expect(titles(p)).toContain("2.2 Card history");
  p = await change(dir, { op: "merge", ref: "2.2", into: "2.1" });
  expect(titles(p)).not.toContain("2.2 Card history");

  const f = (what: string, ref: string | null, typed: object, more = {}) => {
    const box = (v: string) => ({ value: () => v });
    return edit.formChange({
      what,
      ref,
      take: new Set(),
      kind: "left",
      ...Object.fromEntries(
        Object.entries(typed).map(([k, v]) => [k, box(v as string)]),
      ),
      ...more,
    });
  };
  p = await change(
    dir,
    f(
      "add",
      null,
      { title: "Stock", feature: "Counting", work: "Count" },
      {
        adds: "area",
        isDone: true,
      },
    ),
  );
  expect(titles(p)).toContain("3.1.d1 Count");
  p = await change(
    dir,
    f("add", "3", { title: "Orders", work: "Reorder" }, { adds: "feature" }),
  );
  expect(titles(p)).toContain("3.2.l1 Reorder");
  p = await change(
    dir,
    f("add", "3.2", { title: "Order book" }, { adds: "work", kind: "done" }),
  );
  expect(titles(p)).toContain("3.2.d1 Order book");
  expect(p.areas[2]?.features[1]?.done[0]?.from).toEqual([
    "added by hand on the Plan page",
  ]);
  expect(f("rename", "1", { title: "  " }).err).toBeDefined();
  expect(
    f("add", null, { title: "A", feature: "B", work: "" }, { adds: "area" })
      .err,
  ).toBeDefined();
});

test("a change the check refuses, or one on a proposal changed elsewhere, writes nothing", async () => {
  const dir = await machine();
  const seen = await show(dir);
  // The only work of the only feature of an area.
  const refused = await edit.applyChange(
    dir,
    { op: "drop", ref: "2.1.d1" },
    seen,
    run,
  );
  expect(refused.ok).toBe(false);
  expect(refused.err).toContain("Monthly sales");
  expect(await show(dir)).toEqual(seen);

  await run(["project", "proposal", "set", dir, "drop", "1.1.d1"]);
  const now = await show(dir);
  // 1.1.d1 is another entry by now.
  const stale = await edit.applyChange(
    dir,
    { op: "drop", ref: "1.1.d1" },
    seen,
    run,
  );
  expect(stale.ok).toBe(false);
  expect(stale.err).toContain("changed elsewhere");
  expect(await show(dir)).toEqual(now);
});

test("the open entry and branches stay on the same entry when numbers move", () => {
  const after = structuredClone(sample);
  after.areas[0]?.features[0]?.done.splice(0, 1);
  const was = view.proposalItems(sample);
  const now = view.proposalItems(after);
  const id = (list: Any[], title: string) =>
    list.find((x) => x.title === title).id;
  const A = {
    pick: { "a:k": id(was, "Refund a card") },
    open: { "a:k": { P1: true, [id(was, "Card payment")]: true } },
  };
  (globalThis as Any).__fvArt = A;
  view.follow("k", was, now, sample, after, { op: "drop", ref: "1.1.d1" });
  expect(A.pick["a:k"]).toBe(id(now, "Refund a card"));
  expect(A.open["a:k"].P1).toBe(true);
  view.follow("k", now, now, after, after, { op: "drop", ref: "1.1.d1" });
  expect(A.pick["a:k"]).toBeUndefined();
});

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

/** The card over the tree, with the entry of this title open. */
function card(title: string | null) {
  setRecordElements(true);
  const items = view.proposalItems(sample);
  (globalThis as Any).__fvProposals.set("k", {
    at: Date.now(),
    busy: false,
    read: { proposal: sample, approved: false, err: null },
    approving: false,
    failed: null,
    settle: 0,
    items,
    shown: view.marked(items, sample),
    sign: "",
    gen: 0,
  });
  const pick = items.find((x: Any) => x.title === title)?.id;
  (globalThis as Any).__fvArt = {
    pick: pick ? { "a:sd": pick } : {},
    open: {},
  };
  const a = {
    spacedock: true,
    key: "sd",
    project: "demo",
    ctx: { key: "k", fleet: "local", root: "/x" },
  };
  const theme = new Proxy({}, { get: () => "#000000" });
  const got = view.proposalFor({}, theme, {}, a, []);
  const said = got.lines("tree", () => {}).flatMap(words) as string[];
  return { got, said: said.join("\n") };
}

test("an entry not sure of is marked and says why; the open one says what it was read from", () => {
  const closed = card(null);
  const drawn = closed.got.items.map((x: Any) => x.title);
  expect(drawn).toContain(`${view.NOT_SURE}Say why a card was refused`);
  expect(drawn).toContain("Take a card");
  expect(closed.said).toContain("not sure of 1 entry");
  expect(closed.said).toContain("the note may be old");
  expect(closed.said).toContain("Add an area");
  expect(closed.said).not.toContain("Rename");

  const open = card("Say why a card was refused");
  for (const w of ["card.ts:88", "issue #12", "Rename", "Move to…", "Drop"])
    expect(open.said).toContain(w);
});

test("the card still holds the entry once its panel is closed", () => {
  // In a narrow page the panel covers the card, and closing it takes the pick away.
  const first = card("Take a card");
  (globalThis as Any).__fvArt.pick = {};
  const said = first.got
    .lines("tree", () => {})
    .flatMap(words)
    .join("\n");
  expect(said).toContain("Take a card.ts");
  expect(said).toContain("Rename");
});
