// Task P9.SS2.SH2.T2: an open owner decision written into a spacedock's `.scratch` spec or tickets, or
// into `docs/adr`, reaches the Decisions page (`fleetctl bearings`) with nobody running `fleetctl hold`.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { validateBearings } from "../src/bearings.ts";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { type Plan, planPath, readPlan } from "../src/plan-store.ts";
import { findRecordedDecisions } from "../src/recorded-decisions.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-recorded-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const fleetHome = join(base, "home");
const repo = join(base, "repo");
mkdirSync(repo);
spawnSync("git", ["init", "-q"], { cwd: repo });
commission(repo, { fleetHome });

function put(rel: string, text: string) {
  const file = join(repo, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

// The shapes the owner's records really use (docs/adr/0002 and the decision 5 report).
put(
  "docs/adr/0002-berth.md",
  `# The Berth is not an operating-system boundary

Status: proposed. Decision 3 is open and waits for the owner.

## Decision 1: something already settled

Chosen: keep it. The owner said "yes".

## Decision 3: an operating-system boundary around the Berth

Open. The options, none chosen:

1. **None: keep the convention.** The Berth stays a working folder.
2. **A sandbox wrapper on macOS first.** dispatch starts the harness inside a sandbox.
3. **Both systems.** As option 2, plus Windows.

Whatever is chosen, the gitdir stays writable.

## Consequences

- Nothing is built.
`,
);
put(
  ".scratch/fixes/13-report.md",
  `# Report: an unsigned binary, and decision 5

## Decision 5: the options (not chosen)

### Option 1: ad hoc signature (what ships today)

- **Cost.** None.

### Option 2: paid Developer ID with notarization

- **Cost.** USD 99 a year.

## Sources

- Apple.
`,
);
put(
  ".scratch/fixes/issues/04-store.md",
  `# 04: Which store holds the cache

**Status:** needs-decision

The cache could live in sqlite or in files.
`,
);
put(
  ".scratch/fixes/issues/05-done.md",
  `# 05: Already done

**Status:** resolved
`,
);
put(
  ".scratch/fixes/spec.md",
  `# Spec

Status: ready-for-agent

## Implementation Decisions

- Decision 1 (D19): settled.
`,
);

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
  ],
};
mkdirSync(join(repo, ".fleet", "ledger"), { recursive: true });
writeFileSync(planPath(repo), `${JSON.stringify(plan, null, 1)}\n`);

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

interface Held {
  id: string;
  prompt: string;
  options: string[];
  choices: { text: string; recommended: boolean; reason: string }[];
  source?: string;
  gates: { id: string; title: string; status: string };
}
async function bearings(): Promise<Held[]> {
  const b = await run("bearings", "--json", "--root", repo);
  expect(b.code).toBe(0);
  const doc = JSON.parse(b.out);
  expect(validateBearings(doc)).toEqual([]);
  return doc.decisions.flatMap((d: { holds: Held[] }) => d.holds);
}

describe("open decisions recorded in .scratch and docs/adr", () => {
  test("found in the files, decided ones left out", () => {
    const found = findRecordedDecisions(repo);
    expect(found.map((d) => d.source).sort()).toEqual([
      ".scratch/fixes/13-report.md#decision-5",
      ".scratch/fixes/issues/04-store.md#status",
      "docs/adr/0002-berth.md#decision-3",
    ]);
    const d3 = found.find((d) => d.source.endsWith("#decision-3"));
    expect(d3?.options.map((o) => o.text)).toEqual([
      "None: keep the convention",
      "A sandbox wrapper on macOS first",
      "Both systems",
    ]);
    expect(d3?.options[0]?.reason).toBe("The Berth stays a working folder.");
    // None chosen in the record: none is recommended for the owner.
    expect(d3?.options.some((o) => o.recommended)).toBe(false);
    const d5 = found.find((d) => d.source.endsWith("#decision-5"));
    expect(d5?.options.map((o) => o.text)).toEqual([
      "ad hoc signature (what ships today)",
      "paid Developer ID with notarization",
    ]);
  });

  test("bearings holds each one once, under the standing Owner decisions Ship", async () => {
    const holds = await bearings();
    expect(holds.map((h) => h.source).sort()).toEqual([
      ".scratch/fixes/13-report.md#decision-5",
      ".scratch/fixes/issues/04-store.md#status",
      "docs/adr/0002-berth.md#decision-3",
    ]);
    const d3 = holds.find((h) => h.source?.endsWith("#decision-3"));
    expect(d3?.prompt).toContain(
      "Decision 3: an operating-system boundary around the Berth",
    );
    expect(d3?.prompt).toContain("docs/adr/0002-berth.md");
    expect(d3?.options).toHaveLength(3);
    expect(d3?.gates.status).toBe("blocked");
    // A ticket with no options on record still gets two or more to pick from.
    const t4 = holds.find((h) => h.source?.endsWith("#status"));
    expect(t4?.prompt).toContain("Which store holds the cache");
    expect(t4?.options.length).toBeGreaterThanOrEqual(2);

    const p = readPlan(repo) as Plan;
    const ship = p.items.find(
      (i) => i.level === "sprint" && i.title === "Owner decisions",
    );
    expect(ship).toBeDefined();
    expect(p.items.find((i) => i.id === d3?.gates.id)?.parent).toBe(ship?.id);

    // A second look adds nothing.
    expect(await bearings()).toHaveLength(3);
    expect((readPlan(repo) as Plan).items).toHaveLength(p.items.length);
  });

  test("an answered one is not asked again while the record still says open", async () => {
    const d3 = (await bearings()).find((h) =>
      h.source?.endsWith("#decision-3"),
    ) as Held;
    const a = await run(
      "answer",
      d3.id,
      "--root",
      repo,
      "--option",
      "1",
      "--words",
      "keep the convention",
    );
    expect(a.code).toBe(0);
    const left = await bearings();
    expect(left).toHaveLength(2);
    expect(left.some((h) => h.source?.endsWith("#decision-3"))).toBe(false);
    // The task behind it is released to record the answer.
    const p = readPlan(repo) as Plan;
    expect(p.items.find((i) => i.id === d3.gates.id)?.status).toBe("todo");
  });

  test("a new open decision added later is held on the next look", async () => {
    put(
      "docs/adr/0003-new.md",
      `# New

## Decision 7: which colour

Open.

1. **Red.** Loud.
2. **Blue.** Calm.
`,
    );
    const holds = await bearings();
    expect(
      holds.some((h) => h.source === "docs/adr/0003-new.md#decision-7"),
    ).toBe(true);
  });
});
