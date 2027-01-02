// P36.SS9.SH1.T2: proposal done days show the stored day in a zone west of UTC,
// sources say "Read from" everywhere, a station's name on the Map clears its
// planet, and Approve closes the scan's Mission instead of leaving it in review.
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
import { commission } from "../src/commission.ts";
import { writeSpacedockRegistry } from "../src/fleet-home.ts";
import { emptyPlan } from "../src/plan-command.ts";
import { addItem, requirePlan, setItem } from "../src/plan-store.ts";
import type { Proposal } from "../src/project-proposal.ts";
import { approveProposal } from "../src/project-proposal-approve.ts";
import { writeProposal } from "../src/project-proposal-store.ts";
import "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
const load = (f: string): Promise<any> =>
  import(
    pathToFileURL(join(import.meta.dir, "..", "mods", "fleet-view", f)).href
  );

const view = await load("proposalview.js");
const planmodel = await load("planmodel.js");
const lib = await load("lib.js");
const artifacts = await load("artifacts.js");

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-propdays-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const savedHome = process.env.FLEET_HOME;
const savedTz = process.env.TZ;
afterEach(() => {
  if (savedHome === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = savedHome;
  if (savedTz === undefined) delete process.env.TZ;
  else process.env.TZ = savedTz;
});

const sure = (title: string) => ({ title, from: [`${title}.ts`], sure: true });
const sample: Proposal = {
  areas: [
    {
      ...sure("Checkout"),
      features: [
        {
          ...sure("Card payment"),
          state: "there",
          done: [{ ...sure("Take a card"), date: "2026-03-04" }],
          left: [],
        },
      ],
    },
  ],
};

test("a proposal's done day reads as the stored day in a zone west of UTC", () => {
  process.env.TZ = "America/Chicago";
  const items = view.proposalItems(sample);
  const task = items.find((x: { title: string }) => x.title === "Take a card");
  expect(task).toBeDefined();
  expect(task.completed).toBe("2026-03-04");
  expect(planmodel.whenText(task.completed)).toBe("4 Mar 2026");
  expect(lib.fmtDate(task.completed)).toBe("Mar 4");
});

test("proposal item descriptions use 'Read from:' consistently", () => {
  const items = view.proposalItems(sample);
  for (const x of items) {
    if (!x.desc) continue;
    expect(x.desc).toContain("Read from:");
    expect(x.desc).not.toMatch(/^From:/m);
  }
});

test("a station's name on the Map clears its planet even when it wraps", () => {
  // Planet is 138x96 centered at (cx0, cy0) = (250, 254).
  // Single station directly above at (250, 104), ring 54 -> label y = 197 (top = 179).
  // A 25-char title wraps to 2 lines (tall = 36 -> bottom = 215 > 254 - 48 = 206).
  const cx0 = 250;
  const cy0 = 254;
  const x = artifacts.besidePlanet(
    cx0,
    197,
    "Sign in with a magic link",
    false,
    cx0,
    cy0,
    1000,
  );
  // Must have moved sideways past the planet's horizontal edge (cx0 + 69 + 115).
  expect(Math.abs(x - cx0)).toBeGreaterThanOrEqual(69 + 115);
});

test("a station directly above its planet puts its name above the station", () => {
  const cx0 = 250;
  const cy0 = 254;
  const sy = 104;
  const ring = 54;
  const [lx, ly] = artifacts.stationLabelPos(
    cx0,
    sy,
    ring,
    "Card payment",
    false,
    cx0,
    cy0,
    1000,
  );
  expect(lx).toBe(cx0);
  // Placed above the station (sy - ring - 32 = 18), well clear of the planet top (cy0 - 48 = 206).
  expect(ly).toBe(sy - ring - 32);
  expect(ly + 18).toBeLessThan(sy - ring * 0.82 + 20);
});

test("approve closes the scan's Mission instead of leaving it in review", async () => {
  const home = join(base, "home");
  const dir = join(base, "demo");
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

  const epic = await addItem(
    dir,
    { level: "epic", title: "Registering" },
    { newPlan: emptyPlan("demo") },
  );
  const feat = await addItem(dir, {
    level: "feature",
    parent: epic.id,
    title: "Scan",
  });
  const ship = await addItem(dir, {
    level: "sprint",
    parent: feat.id,
    title: "Scan",
  });
  const scan = await addItem(dir, {
    level: "task",
    parent: ship.id,
    title: "Scan demo",
  });
  await setItem(dir, scan.id, { status: "review" });

  await writeProposal(dir, sample, { machine: "laptop" });
  const res = await approveProposal(dir, { actor: "owner" });
  expect(res.changed).toBe(true);

  const items = requirePlan(dir).items;
  const after = items.find((i) => i.id === scan.id);
  expect(after?.status).toBe("done");
  expect(items.find((i) => i.id === epic.id)?.status).toBe("done");
});
