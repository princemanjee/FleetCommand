// The project page's Grilling and Spec tab with Approve (task P35.SS6.SH1.T1, spec part 5.4, part 7 ticket 16).
// Runs real fleetctl commands against throwaway fleet homes and throwaway git repositories, and checks what
// projectIntake draws for waiting rounds, answered rounds, spec text, Approve and the link to the Plan page.
import { afterAll, afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { writeSpacedockRegistry } from "../src/fleet-home.ts";
import { writeProposal } from "../src/project-proposal-store.ts";
import {
  type RecordedElement,
  type RecordedOp,
  setRecordElements,
  sharedStore,
} from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
const load = (f: string): Promise<any> =>
  import(
    pathToFileURL(join(import.meta.dir, "..", "mods", "fleet-view", f)).href
  );
const view = await load("projectintake.js");

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-intakeview-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const savedHome = process.env.FLEET_HOME;
afterEach(() => {
  if (savedHome === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = savedHome;
  delete process.env.FLEET_COMMANDER_TASK;
  view.resetIntake();
  sharedStore.clear();
  setRecordElements(false);
});

let n = 0;
function makeProject() {
  const home = join(base, `m${n}`, "home");
  const dir = join(base, `m${n++}`, "demo");
  mkdirSync(home, { recursive: true });
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(home, "settings.json"),
    JSON.stringify({ sector: "here" }),
  );
  const git = (...a: string[]) => {
    const r = spawnSync("git", ["-C", dir, ...a], {
      encoding: "utf8",
      windowsHide: true,
    });
    if (r.status !== 0)
      throw new Error(`git ${a.join(" ")} failed: ${r.stderr}`);
    return r.stdout.trim();
  };
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.invalid");
  git("config", "user.name", "t");
  git("config", "commit.gpgsign", "false");
  writeFileSync(join(dir, ".gitignore"), "/.fleet/\n");
  writeFileSync(join(dir, "README.md"), "# demo\n");
  git("add", ".");
  git("commit", "-q", "-m", "first");
  process.env.FLEET_HOME = home;
  commission(dir);
  writeSpacedockRegistry(home, [{ name: "demo", path: dir }]);
  return { home, dir, git };
}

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

async function createGrillTask(dir: string) {
  const res = await fleetctl([
    "ask",
    "--new-planet",
    "Build sign in and billing",
    "--root",
    dir,
  ]);
  expect(res.ok).toBe(true);
  const plan = await fleetctl(["plan", "list", "--json", "--root", dir]);
  expect(plan.ok).toBe(true);
  const parsed = JSON.parse(plan.out);
  const items = (Array.isArray(parsed) ? parsed : parsed.items) as Array<{
    id: string;
    title: string;
    detail?: Record<string, string>;
  }>;
  const grill = items.find((i) =>
    i.title.startsWith("Grill, spec and tickets:"),
  );
  if (!grill || !grill.detail?.ask_folder) {
    throw new Error(`no grill task found: ${plan.out}`);
  }
  return { task: grill.id, folder: grill.detail.ask_folder };
}

async function askQuestion(
  dir: string,
  origin: string,
  prompt: string,
  opt1: string,
  opt2: string,
  extra: string[] = [],
): Promise<string> {
  const res = await fleetctl([
    "hold",
    origin,
    "--root",
    dir,
    "--prompt",
    prompt,
    "--option",
    opt1,
    "--reason",
    "First choice",
    "--option",
    opt2,
    "--reason",
    "Second choice",
    "--recommend",
    "1",
    ...extra,
  ]);
  expect(res.ok).toBe(true);
  const list = await fleetctl(["hold", "list", "--json", "--root", dir]);
  expect(list.ok).toBe(true);
  const holds = JSON.parse(list.out) as Array<{ id: string; prompt: string }>;
  const hit = holds.find((h) => h.prompt === prompt);
  if (!hit) throw new Error(`hold not found for prompt: ${prompt}`);
  return hit.id;
}

const ctxOf = (dir: string) =>
  view.intakeCtx({ slug: "demo", name: "demo", path: dir, fleet: "local" });
const readLocalFile = (p: string) => readFile(p, "utf8").catch(() => null);

// ---- element tree helpers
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
const findById = (e: unknown, id: string): RecordedElement | null => {
  if (!e || (typeof e !== "object" && typeof e !== "function")) return null;
  if (ops(e).some(([name, a]) => name === "id" && a[0] === id))
    return e as RecordedElement;
  for (const k of kids(e)) {
    const hit = findById(k, id);
    if (hit) return hit;
  }
  return null;
};

function renderWithRead(
  read: object,
  proj = { slug: "demo", name: "demo", path: "/demo", fleet: "local" },
) {
  setRecordElements(true);
  const ctx = view.intakeCtx(proj);
  (globalThis as unknown as { __fvIntake: Map<string, object> }).__fvIntake.set(
    ctx.key,
    {
      at: Date.now(),
      busy: false,
      read,
      picks: {},
      inputs: {},
      sending: {},
      qErr: {},
      approving: false,
      specErr: null,
    },
  );
  const theme = new Proxy({}, { get: () => "#000000" });
  const el = view.projectIntake({}, theme, proj, {
    spawn: () => {},
    notify: () => {},
  });
  return { el, said: words(el).join("\n") };
}

test("answering on the Grilling tab updates the Decisions page, and answering on Decisions updates the tab", async () => {
  const { dir } = makeProject();
  const { task } = await createGrillTask(dir);
  const q1 = await askQuestion(
    dir,
    task,
    "Which sign-in method?",
    "Email link",
    "Password",
  );
  const q2 = await askQuestion(
    dir,
    task,
    "Which billing cadence?",
    "Monthly",
    "Annual",
  );

  const ctx = ctxOf(dir);
  const before = await view.readIntakeState(ctx, fleetctl, readLocalFile);
  expect(before.err).toBeNull();
  expect(before.intake.rounds).toHaveLength(1);
  expect(before.intake.rounds[0].state).toBe("waiting");
  expect(before.intake.rounds[0].questions).toHaveLength(2);

  // Answer Q1 as the Grilling tab does.
  const q1Obj = before.intake.rounds[0].questions.find(
    (q: { hold: string }) => q.hold === q1,
  );
  const argv1 = view.questionAnswerArgs(
    q1Obj,
    { indexes: [0], words: "" },
    dir,
    "fleet-admiral",
  );
  expect(argv1).toEqual([
    "answer",
    q1,
    "--by",
    "fleet-admiral",
    "--root",
    dir,
    "--option",
    "1",
  ]);
  const ans1 = await fleetctl(argv1);
  expect(ans1.ok).toBe(true);

  // The Decisions page (`bearings --json`) sees Q1 answered and Q2 still open.
  const bearings1 = await fleetctl(["bearings", "--json"]);
  expect(bearings1.ok).toBe(true);
  const b1 = JSON.parse(bearings1.out);
  const openIds1 = (b1.decisions ?? []).flatMap(
    (d: { holds?: { id: string }[] }) => (d.holds ?? []).map((h) => h.id),
  );
  const ansIds1 = (b1.answered ?? []).flatMap(
    (d: { holds?: { id: string }[] }) => (d.holds ?? []).map((h) => h.id),
  );
  expect(openIds1).not.toContain(q1);
  expect(openIds1).toContain(q2);
  expect(ansIds1).toContain(q1);

  // Answer Q2 on the Decisions page (`fleetctl answer` directly).
  const ans2 = await fleetctl([
    "answer",
    q2,
    "--by",
    "fleet-admiral",
    "--root",
    dir,
    "--option",
    "2",
    "--words",
    "Annual fits best",
  ]);
  expect(ans2.ok).toBe(true);

  // The Grilling tab now shows both questions and the round as answered.
  const after = await view.readIntakeState(ctx, fleetctl, readLocalFile);
  expect(after.err).toBeNull();
  expect(after.intake.rounds[0].state).toBe("answered");
  const afterQ1 = after.intake.rounds[0].questions.find(
    (q: { hold: string }) => q.hold === q1,
  );
  const afterQ2 = after.intake.rounds[0].questions.find(
    (q: { hold: string }) => q.hold === q2,
  );
  expect(afterQ1.state).toBe("answered");
  expect(view.formatAnswer(afterQ1.answer)).toContain("Email link");
  expect(afterQ2.state).toBe("answered");
  expect(view.formatAnswer(afterQ2.answer)).toContain("Annual");
});

test("spec text is read and Approve marks it approved with a link to the proposal on the Plan page", async () => {
  const { dir, git } = makeProject();
  const { task, folder } = await createGrillTask(dir);
  const specFile = `${folder}/spec.md`;
  mkdirSync(join(dir, folder), { recursive: true });
  writeFileSync(
    join(dir, specFile),
    "# Demo Spec\n\nUsers sign in with an email link.\n",
  );
  git("add", specFile);
  git("commit", "-q", "-m", "add spec");
  const commit = git("rev-parse", "--short", "HEAD");

  await askQuestion(
    dir,
    task,
    `Approve the spec ${specFile} at commit ${commit}?`,
    "Approve the spec",
    "Change it first",
  );

  const ctx = ctxOf(dir);
  const before = await view.readIntakeState(ctx, fleetctl, readLocalFile);
  expect(before.err).toBeNull();
  expect(before.intake.spec.state).toBe("waiting");
  expect(before.specText).toContain("Users sign in with an email link.");

  // Render before Approve: spec text and Approve button are shown.
  const beforeDraw = renderWithRead(before, {
    slug: "demo",
    name: "demo",
    path: dir,
    fleet: "local",
  });
  expect(beforeDraw.said).toContain("Users sign in with an email link.");
  expect(beforeDraw.said).toContain("Approve");
  expect(findById(beforeDraw.el, "mp-intake-spec-approve")).not.toBeNull();

  // Approve the spec using specApproveArgs (sends --option 1, not --words "Approved", because option 1 approves).
  expect(before.specOptions.length).toBeGreaterThanOrEqual(2);
  const approveArgv = view.specApproveArgs(
    before.intake.spec,
    dir,
    "fleet-admiral",
    before.specOptions,
  );
  expect(approveArgv).toEqual([
    "answer",
    before.intake.spec.decision,
    "--by",
    "fleet-admiral",
    "--root",
    dir,
    "--option",
    "1",
  ]);
  const approvedRes = await fleetctl(approveArgv);
  expect(approvedRes.ok).toBe(true);

  // Write a proposal so the tab shows its area count and links to the Plan page.
  await writeProposal(
    dir,
    {
      areas: [
        {
          title: "Auth",
          from: [specFile],
          sure: true,
          features: [
            {
              title: "Sign in",
              state: "new",
              from: [specFile],
              sure: true,
              done: [],
              left: [
                { title: "Email link login", from: [specFile], sure: true },
              ],
            },
          ],
        },
      ],
    },
    { machine: "here" },
  );

  const after = await view.readIntakeState(ctx, fleetctl, readLocalFile);
  expect(after.err).toBeNull();
  expect(after.intake.spec.approved).toBe(true);
  expect(after.intake.spec.state).toBe("approved");
  expect(after.intake.proposal.waiting).toBe(true);

  // Render after Approve: says approved and links to the proposal on the Plan page.
  const afterDraw = renderWithRead(after, {
    slug: "demo",
    name: "demo",
    path: dir,
    fleet: "local",
  });
  expect(afterDraw.said).toContain("Spec approved");
  expect(afterDraw.said).toContain("Open proposal on Plan page");
  expect(findById(afterDraw.el, "mp-intake-spec-approve")).toBeNull();
  const planBtn = findById(afterDraw.el, "mp-intake-open-proposal");
  expect(planBtn).not.toBeNull();

  // Clicking the link opens the project's Plan page.
  const clickOp = ops(planBtn).find(([name]) => name === "on_click");
  expect(clickOp).toBeDefined();
  (clickOp?.[1][0] as () => void)();
  const viewState = sharedStore.get("mp.view") as {
    kind?: string;
    slug?: string;
    tab?: string;
  };
  expect(viewState?.kind).toBe("project");
  expect(viewState?.slug).toBe("demo");
  expect(viewState?.tab).toBe("plan");
});

test("questionAnswerArgs supports single-select, multi-select, custom words and validation", () => {
  const single = {
    hold: "P1.D1",
    multi: false,
    options: [
      { text: "A", recommended: false },
      { text: "B", recommended: true },
    ],
  };
  const multi = {
    hold: "P1.D2",
    multi: true,
    options: [
      { text: "A", recommended: true },
      { text: "B", recommended: true },
      { text: "C", recommended: false },
    ],
  };
  expect(view.defaultPick(single)).toEqual([1]);
  expect(view.defaultPick(multi)).toEqual([0, 1]);
  expect(
    view.questionAnswerArgs(
      multi,
      { indexes: [0, 2], words: "both" },
      "/r",
      "fleet-admiral",
    ),
  ).toEqual([
    "answer",
    "P1.D2",
    "--by",
    "fleet-admiral",
    "--root",
    "/r",
    "--option",
    "1",
    "--option",
    "3",
    "--words",
    "both",
  ]);
  expect(
    view.questionAnswerArgs(
      single,
      { indexes: [], words: "custom only" },
      "/r",
      "fleet-admiral",
    ),
  ).toEqual([
    "answer",
    "P1.D1",
    "--by",
    "fleet-admiral",
    "--root",
    "/r",
    "--words",
    "custom only",
  ]);
  expect(
    view.questionAnswerArgs(
      single,
      { indexes: [], words: "   " },
      "/r",
      "fleet-admiral",
    ),
  ).toBeNull();
});

test("waiting rounds render before answered rounds and show options and Answer button", () => {
  const intake = {
    project: "demo",
    task: "P1.SS1.SH1.T1",
    rounds: [
      {
        round: 1,
        hold: "P1.D1",
        state: "answered",
        questions: [
          {
            hold: "P1.D1",
            prompt: "Old question",
            options: [{ text: "Yes", recommended: true }],
            multi: false,
            reasons: "",
            state: "answered",
            answer: { option: "Yes", words: "Yes", chosen: ["Yes"], at: "" },
          },
        ],
      },
      {
        round: 2,
        hold: "P1.D2",
        state: "waiting",
        questions: [
          {
            hold: "P1.D2",
            prompt: "New question",
            options: [
              { text: "Fast", reason: "Quick to build", recommended: true },
              { text: "Thorough", reason: "More work", recommended: false },
            ],
            multi: false,
            reasons: "Choose the rollout pace.",
            state: "waiting",
          },
        ],
      },
    ],
    spec: { written: false, approved: false, state: "not-written" },
    proposal: { waiting: false, areas: 0 },
  };
  const { el, said } = renderWithRead({ intake, specText: null, err: null });
  expect(said).toContain("Round 2");
  expect(said).toContain("Waiting on you");
  expect(said).toContain("New question");
  expect(said).toContain("1. Fast");
  expect(said).toContain("Recommended");
  expect(said).toContain("Quick to build");
  expect(said).toContain("Round 1");
  expect(said).toContain("Answered");
  expect(findById(el, "mp-intake-ans-P1_D2")).not.toBeNull();
  expect(findById(el, "mp-intake-ans-P1_D1")).toBeNull();
  expect(said.indexOf("Round 2")).toBeLessThan(said.indexOf("Round 1"));
});

test("specApproveArgs picks the approving option by number, falls back to words when none approves, and polls every 20s", () => {
  expect(view.POLL_MS).toBe(20000);
  const spec = { state: "waiting", decision: "P1.D9" };
  expect(
    view.specApproveArgs(spec, "/r", "fleet-admiral", [
      { text: "Request changes" },
      { text: "Yes, approve this spec" },
    ]),
  ).toEqual([
    "answer",
    "P1.D9",
    "--by",
    "fleet-admiral",
    "--root",
    "/r",
    "--option",
    "2",
  ]);
  expect(
    view.specApproveArgs(spec, "/r", "fleet-admiral", [
      { text: "Needs more work" },
      { text: "Hold off for now" },
    ]),
  ).toEqual([
    "answer",
    "P1.D9",
    "--by",
    "fleet-admiral",
    "--root",
    "/r",
    "--words",
    "Approved",
  ]);
});

test("not-accepted spec renders 'Answered yes, but ...' with the gate's reason and toolbar lists the tab", async () => {
  const { el, said } = renderWithRead({
    intake: {
      project: "demo",
      task: "P1.SS1.SH1.T1",
      rounds: [],
      spec: {
        written: true,
        file: ".scratch/demo/spec.md",
        approved: false,
        state: "not-accepted",
        decision: "P1.D3",
        commit: "abc1234",
        reason: "the answer was by first-mate, not the owner (fleet-admiral)",
      },
      proposal: { waiting: false, areas: 0 },
    },
    specText: "# Spec\n",
    specOptions: [],
    err: null,
  });
  expect(said).toContain("Not accepted");
  expect(said).toContain(
    "Answered yes, but the answer was by first-mate, not the owner (fleet-admiral).",
  );
  expect(findById(el, "mp-intake-spec-unaccepted")).not.toBeNull();
  expect(findById(el, "mp-intake-spec-approve")).toBeNull();

  const tb = await load("toolbar.js");
  expect(tb.PROJECT_TABS).toContainEqual(["intake", "Grilling & Spec"]);
});

test("Approve says approved only when the gate accepts it, else why not, with a way on", async () => {
  const { dir, git } = makeProject();
  const { task, folder } = await createGrillTask(dir);
  const specFile = `${folder}/spec.md`;
  mkdirSync(join(dir, folder), { recursive: true });
  writeFileSync(join(dir, specFile), "# Demo Spec\n");
  git("add", specFile);
  git("commit", "-q", "-m", "add spec");
  const commit = git("rev-parse", "--short", "HEAD");
  const proj = { slug: "demo", name: "demo", path: dir, fleet: "local" };
  const ctx = ctxOf(dir);

  // Presses Approve on a newly asked approval, as `by`.
  const press = async (ask: string, by: string) => {
    await askQuestion(
      dir,
      task,
      `${ask} the spec ${specFile} at commit ${commit}?`,
      "Approve the spec",
      "Change it first",
    );
    const read = await view.readIntakeState(ctx, fleetctl, readLocalFile);
    const s = { read, approving: false, specErr: null };
    const said: string[][] = [];
    let done: Promise<void> = Promise.resolve();
    const cx = {
      spawn: (f: (c: unknown) => Promise<void>) => {
        done = f(cx);
      },
      notify: () => {},
    };
    view.approveSpec(null, ctx, s, read.intake.spec, cx, {
      write: fleetctl,
      run: fleetctl,
      readFile: readLocalFile,
      say: (...a: string[]) => said.push(a),
      by,
    });
    await done;
    return { read: s.read, said };
  };

  const refused = await press("Approve", "proof");
  expect(refused.read.intake.spec.state).toBe("not-accepted");
  expect(refused.said).toEqual([
    [
      "Spec not approved",
      `Answered yes, but ${refused.read.intake.spec.reason}.`,
      "error",
    ],
  ]);
  const drawn = renderWithRead(refused.read, proj);
  expect(drawn.said).toContain("Answered yes, but");
  const way = findById(drawn.el, "mp-intake-spec-decisions");
  const click = ops(way).find(([name]) => name === "on_click");
  (click?.[1][0] as () => void)();
  expect((sharedStore.get("mp.view") as { kind?: string }).kind).toBe(
    "decisions",
  );

  const accepted = await press("Please approve", "fleet-admiral");
  expect(accepted.read.intake.spec.state).toBe("approved");
  expect(accepted.said).toEqual([["Spec approved", specFile, "success"]]);
});
