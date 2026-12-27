// Task P10.SS1.SH1.T233: the window-proof gate. `task accept` and `ship merge` refuse a Task whose
// branch changes FleetView (or a src/ file a FleetView page reads through) unless window proof
// was recorded on the branch's head commit; a change touching no page is not gated; only the
// owner passes --owner-override, and it is recorded.
// The same command on macOS and Windows: bun test test/window-proof.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { berthMain } from "../src/berth-cli.ts";
import { commission } from "../src/commission.ts";
import {
  enqueueLanding,
  landDir,
  readLandQueue,
  runLandQueue,
} from "../src/land.ts";
import { appendEvent } from "../src/ledger.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import {
  acceptItem,
  addItem,
  findItem,
  markReady,
  requirePlan,
} from "../src/plan-store.ts";
import { settleReviews } from "../src/review-close.ts";
import { runShipCommand } from "../src/ship-cli.ts";
import { mergeTask } from "../src/ship-merge.ts";
import {
  ANY_PAGE,
  gatedFiles,
  notOwner,
  PAGE_READS,
  pictureSize,
  proofPath,
  readProofs,
  windowGate,
} from "../src/window-proof.ts";
import { runTaskAccept, runTaskProof } from "../src/window-proof-cli.ts";

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-wproof-")));
process.env.FLEET_HOME = join(base, "home");
afterAll(() => rmSync(base, { recursive: true, force: true }));

const OWNER_ENV: Record<string, string> = {};

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@x.invalid", ...args],
    { cwd, encoding: "utf8" },
  );
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

let n = 0;
/** A repository with task T1 and a branch fleet/cmd/T1 that writes `files`. */
async function repoWithBranch(files: Record<string, string>): Promise<string> {
  const repo = join(base, `repo${n++}`);
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "README.md"), "r\n");
  git(repo, "add", "README.md");
  git(repo, "commit", "-q", "-m", "init");
  commission(repo);
  await runPlanCommand("plan", ["init", "--root", repo], {
    out: () => {},
    err: () => {},
  });
  await addItem(repo, { level: "epic", id: "P1", title: "E" });
  await addItem(repo, { level: "feature", id: "F1", parent: "P1", title: "F" });
  await addItem(repo, { level: "sprint", id: "S1", parent: "F1", title: "S" });
  await addItem(repo, { level: "task", id: "T1", parent: "S1", title: "T" });
  git(repo, "checkout", "-q", "-b", "fleet/cmd/T1");
  commitFiles(repo, files);
  git(repo, "checkout", "-q", "main");
  return repo;
}

function commitFiles(repo: string, files: Record<string, string>): void {
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(join(repo, f, ".."), { recursive: true });
    writeFileSync(join(repo, f), text);
  }
  git(repo, "add", ...Object.keys(files));
  git(repo, "commit", "-q", "-m", "work");
}

/** A commit on fleet/cmd/T1 made after the branch was first written. */
function moreWork(repo: string, files: Record<string, string>): void {
  git(repo, "checkout", "-q", "fleet/cmd/T1");
  commitFiles(repo, files);
  git(repo, "checkout", "-q", "main");
}

/** A PNG header of `w` x `h`, with `tag` after it so each picture is different. */
function png(w: number, h: number, tag: string): Buffer {
  const b = Buffer.alloc(33);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write("IHDR", 12, "latin1");
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return Buffer.concat([b, Buffer.from(tag)]);
}

let shots = 0;
function pictures(names: string[], w = 1280, h = 800): string {
  const dir = join(base, `shots${shots++}`);
  mkdirSync(dir);
  for (const name of names)
    writeFileSync(join(dir, name), png(w, h, `${dir}/${name}`));
  return dir;
}

function io(repo: string, env: Record<string, string> = OWNER_ENV) {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    o: {
      out: (l: string) => out.push(l),
      err: (l: string) => err.push(l),
      cwd: repo,
      env,
      callerRole: async (): Promise<string | undefined> => undefined,
      land: false as const,
    },
  };
}

async function accept(
  repo: string,
  extra: string[] = [],
  env?: Record<string, string>,
) {
  const x = io(repo, env);
  const code = await runTaskAccept(["T1", "checked", "it", ...extra], x.o);
  return { code, out: x.out.join("\n"), err: x.err.join("\n") };
}

async function proof(repo: string, folder: string, pages: string) {
  const x = io(repo);
  const code = await runTaskProof(
    ["T1", "--pictures", folder, "--pages", pages, "--machine", "pc"],
    x.o,
  );
  return { code, out: x.out.join("\n"), err: x.err.join("\n") };
}

// Task P29.SS2.SH1.T1: on 25 Dec the PC's local main was 41 commits behind origin's, so a branch that had merged
// origin's main was refused for the FleetView files of other Tasks.
describe("this machine's main is behind origin's", () => {
  /** T1's branch writes `files` and has merged a FleetView commit of another Task, which only origin's main has. */
  async function behind(files: Record<string, string>): Promise<string> {
    const repo = await repoWithBranch(files);
    const origin = `${repo}-origin.git`;
    git(base, "init", "-q", "--bare", "-b", "main", origin);
    git(repo, "remote", "add", "origin", origin);
    git(repo, "push", "-q", "origin", "main");
    git(repo, "fetch", "-q", "origin");
    const other = `${repo}-other`;
    git(base, "clone", "-q", origin, other);
    commitFiles(other, { "mods/fleet-view/dashboard.js": "another Task's\n" });
    git(other, "push", "-q", "origin", "main");
    git(repo, "checkout", "-q", "fleet/cmd/T1");
    // By its path, so neither main nor origin/main moves here: both are behind.
    git(repo, "pull", "-q", "--no-rebase", "--no-edit", origin, "main");
    git(repo, "checkout", "-q", "main");
    return repo;
  }

  test("a branch with no FleetView file of its own is accepted, and local main is not moved", async () => {
    const repo = await behind({ "notes.txt": "x\n" });
    const main0 = git(repo, "rev-parse", "main");
    const r = await accept(repo);
    expect(r.err).not.toContain("window proof");
    expect(r.code).toBe(0);
    expect(git(repo, "rev-parse", "main")).toBe(main0);
  });

  test("a branch that changes FleetView itself is still refused, for its own file only", async () => {
    const repo = await behind({ "mods/fleet-view/spendview.js": "x\n" });
    const r = await accept(repo);
    expect(r.code).toBe(1);
    expect(r.err).toContain("spendview.js");
    expect(r.err).not.toContain("dashboard.js");
  });

  test("with origin out of reach, what is here of origin's main is used", async () => {
    const repo = await behind({ "notes.txt": "x\n" });
    git(repo, "fetch", "-q", "origin");
    git(repo, "remote", "set-url", "origin", `${repo}-gone.git`);
    expect((await accept(repo)).code).toBe(0);
  });

  test("with origin out of reach, the pages a merged side branch brings are the branch's own", async () => {
    const repo = await behind({ "notes.txt": "x\n" });
    git(repo, "checkout", "-q", "-b", "side", "main");
    commitFiles(repo, { "mods/fleet-view/spendview.js": "side work\n" });
    git(repo, "checkout", "-q", "fleet/cmd/T1");
    // Whoever makes the merge writes its message: this one says that it is main's.
    git(
      repo,
      "merge",
      "-q",
      "-m",
      "Merge remote-tracking branch 'origin/main' into fleet/cmd/T1",
      "side",
    );
    git(repo, "checkout", "-q", "main");
    git(repo, "remote", "set-url", "origin", `${repo}-gone.git`);
    const r = await accept(repo);
    expect(r.code).toBe(1);
    expect(r.err).toContain("spendview.js");
    expect(r.err).toContain("could not be fetched");
  });
});

// Task P30.SS1.SH1.T13: a proof was recorded from a run whose window log said a step had been cut off.
describe("a window whose own log says a step was cut off", () => {
  test("is no proof, whatever its pictures show; the same pictures with a clean log are", async () => {
    const repo = await repoWithBranch({
      "mods/fleet-view/dashboard.js": "x\n",
    });
    const dir = pictures(["dashboard.png"]);
    const log = join(dir, "window-output.log");
    writeFileSync(
      log,
      "WARN a reload\n\x1b[31mERROR\x1b[0m error in gpui.spawn: interrupted\n",
    );
    const no = await proof(repo, dir, "dashboard");
    expect(no.code).toBe(1);
    expect(no.err).toContain("cut off (1 time)");
    expect(no.err).toContain("error in gpui.spawn: interrupted");
    writeFileSync(log, "WARN a reload\n");
    expect((await proof(repo, dir, "dashboard")).code).toBe(0);
  });
});

const accepted = (repo: string) =>
  findItem(requirePlan(repo), "T1").accepted !== undefined;

describe("the list of files a page reads through", () => {
  test("every entry still names files that exist", () => {
    const root = join(import.meta.dir, "..");
    const all = [
      ...readdirSync(join(root, "mods", "fleet-view")).map(
        (f) => `mods/fleet-view/${f}`,
      ),
      ...readdirSync(join(root, "src")).map((f) => `src/${f}`),
    ];
    for (const r of PAGE_READS)
      expect({ what: r.what, found: all.some((f) => r.match.test(f)) }).toEqual(
        { what: r.what, found: true },
      );
  });

  test("FleetView and its reads are gated; docs and this gate's own files are not", () => {
    const g = gatedFiles([
      "mods/fleet-view/mailbox.js",
      "mods/fleet-view/lib.js",
      "mods/fleet-view/boardview.js",
      "src/livestore-pages.ts",
      "src/spend-panel.ts",
      "src/plan-store.ts",
      "src/decision-files.ts",
      "src/chat-log.ts",
      "src/mailbox.ts",
      "src/bearings.ts",
      "src/screen-fleet.ts",
    ]);
    expect(g.map((x) => x.pages[0])).toEqual([
      "mailbox",
      ANY_PAGE,
      "board",
      ANY_PAGE,
      "spend",
      "tasks",
      "decisions",
      "chat",
      "mailbox",
      ANY_PAGE,
      ANY_PAGE,
    ]);
    expect(
      gatedFiles([
        "docs/development.md",
        "docs/supervisor-contract.md",
        "src/supervisor-contract.generated.ts",
        "src/window-proof.ts",
        "src/window-proof-cli.ts",
        "src/cli.ts",
        "src/ship-cli.ts",
        "test/window-proof.test.ts",
        "src/livestore-pages.test.ts.bak",
      ]),
    ).toEqual([]);
  });

  test("a picture's size is read from a PNG; anything else is not a picture", () => {
    const dir = pictures(["a.png"], 640, 480);
    expect(pictureSize(join(dir, "a.png"))).toEqual({
      width: 640,
      height: 480,
    });
    writeFileSync(join(dir, "b.png"), "not a picture");
    expect(pictureSize(join(dir, "b.png"))).toBeUndefined();
  });
});

describe("task accept", () => {
  test("refused without proof, naming the page and the commit", async () => {
    const repo = await repoWithBranch({
      "mods/fleet-view/mailbox.js": "x\n",
    });
    const head = git(repo, "rev-parse", "fleet/cmd/T1").slice(0, 7);
    const r = await accept(repo);
    expect(r.code).toBe(1);
    expect(r.err).toContain("not accepted");
    expect(r.err).toContain("mods/fleet-view/mailbox.js");
    expect(r.err).toContain("it has no window proof");
    expect(r.err).toContain("the mailbox page");
    expect(r.err).toContain(`on commit ${head}`);
    expect(accepted(repo)).toBe(false);
  });

  test("refused with proof on an older commit; accepted with proof on the head", async () => {
    const repo = await repoWithBranch({
      "mods/fleet-view/mailbox.js": "x\n",
    });
    const old = git(repo, "rev-parse", "fleet/cmd/T1").slice(0, 7);
    const p1 = await proof(repo, pictures(["mailbox.png"]), "mailbox");
    expect(p1.code).toBe(0);
    expect(p1.out).toContain(`on commit ${old}`);
    moreWork(repo, { "mods/fleet-view/mailbox.js": "y\n" });
    const head = git(repo, "rev-parse", "fleet/cmd/T1").slice(0, 7);

    const r1 = await accept(repo);
    expect(r1.code).toBe(1);
    expect(r1.err).toContain(`taken on commit ${old}`);
    expect(r1.err).toContain(`branch head ${head}`);
    expect(accepted(repo)).toBe(false);

    // Proof naming the wrong page does not count either.
    expect((await proof(repo, pictures(["x.png"]), "decisions")).code).toBe(0);
    const r2 = await accept(repo);
    expect(r2.code).toBe(1);
    expect(r2.err).toContain("does not show the mailbox page");

    const p2 = await proof(repo, pictures(["mailbox.png"]), "mailbox");
    expect(p2.code).toBe(0);
    const r3 = await accept(repo);
    // This Task was never reported done with a proof, and the accept says so (task P29.SS2.SH1.T1).
    expect(r3.err).toBe(
      "fleetctl task: warning: T1 is a build Task with no done report on this machine, so nothing shows that it works; accepted all the same, by the owner's own hand",
    );
    expect(r3.code).toBe(0);
    expect(r3.out).toContain("window proof: mailbox seen on pc");
    expect(accepted(repo)).toBe(true);

    // Kept on the Task: the record, and a note.
    const rec = readProofs(repo, "T1");
    expect(rec.proofs.length).toBe(3);
    expect(rec.proofs[2]?.machine).toBe("pc");
    const notes = findItem(requirePlan(repo), "T1").notes ?? [];
    expect(notes.some((x) => x.text.includes("Window proof: mailbox"))).toBe(
      true,
    );
  });

  test("a change touching no page is accepted as before", async () => {
    const repo = await repoWithBranch({ "docs/notes.md": "words\n" });
    const r = await accept(repo);
    expect(r.code).toBe(0);
    expect(accepted(repo)).toBe(true);
    expect(existsSync(proofPath(repo, "T1"))).toBe(false);
  });

  test("a src read FleetView pages go through is gated too", async () => {
    const repo = await repoWithBranch({ "src/spend-panel.ts": "x\n" });
    const r = await accept(repo);
    expect(r.code).toBe(1);
    expect(r.err).toContain("the spend page");
  });

  test("only the owner passes --owner-override, and it is recorded", async () => {
    const repo = await repoWithBranch({
      "mods/fleet-view/mailbox.js": "x\n",
    });
    // The First Mate (an agent's harness) cannot.
    const fm = await accept(repo, ["--owner-override", "ship it"], {
      CLAUDECODE: "1",
    });
    expect(fm.code).toBe(1);
    expect(fm.err).toContain("only the owner passes --owner-override");
    expect(accepted(repo)).toBe(false);
    const x = io(repo);
    x.o.callerRole = async () => "first-mate";
    expect(
      await runTaskAccept(["T1", "ok", "--owner-override", "ship it"], x.o),
    ).toBe(1);
    expect(accepted(repo)).toBe(false);

    const own = await accept(repo, ["--owner-override", "I saw it myself"]);
    expect(own.code).toBe(0);
    expect(own.out).toContain("passed on the owner's word");
    expect(accepted(repo)).toBe(true);
    const rec = readProofs(repo, "T1");
    expect(rec.overrides[0]?.words).toBe("I saw it myself");
    expect(rec.overrides[0]?.commit).toBe(
      git(repo, "rev-parse", "fleet/cmd/T1"),
    );
  });
});

describe("task proof", () => {
  test("refuses pictures taken before the branch's last commit, stubs and reused pictures", async () => {
    const repo = await repoWithBranch({
      "mods/fleet-view/mailbox.js": "x\n",
    });
    const early = pictures(["a.png"]);
    utimesSync(
      join(early, "a.png"),
      new Date(2001, 0, 1),
      new Date(2001, 0, 1),
    );
    const r1 = await proof(repo, early, "mailbox");
    expect(r1.code).toBe(1);
    expect(r1.err).toContain("before the branch's last commit");

    const small = pictures(["a.png"], 10, 10);
    expect((await proof(repo, small, "mailbox")).err).toContain("too small");

    const fake = join(base, `fake${shots++}`);
    mkdirSync(fake);
    writeFileSync(join(fake, "a.png"), "text");
    expect((await proof(repo, fake, "mailbox")).err).toContain(
      "not a PNG or JPEG",
    );

    const empty = join(base, `empty${shots++}`);
    mkdirSync(empty);
    expect((await proof(repo, empty, "mailbox")).err).toContain(
      "holds no pictures",
    );

    const good = pictures(["a.png"]);
    expect((await proof(repo, good, "mailbox")).code).toBe(0);
    moreWork(repo, { "mods/fleet-view/mailbox.js": "y\n" });
    // The same files again, touched to look new, are not new pictures.
    const now = new Date(Date.now() + 5000);
    utimesSync(join(good, "a.png"), now, now);
    expect((await proof(repo, good, "mailbox")).err).toContain(
      "earlier proof used",
    );
    expect(existsSync(proofPath(repo, "T1"))).toBe(true);
    expect(
      JSON.parse(readFileSync(proofPath(repo, "T1"), "utf8")).proofs.length,
    ).toBe(1);
  });
});

describe("ship merge", () => {
  async function merge(repo: string, extra: string[] = []) {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runShipCommand(
      ["merge", "T1", "--repo", repo, ...extra],
      {
        out: (l) => out.push(l),
        err: (l) => err.push(l),
        env: OWNER_ENV,
        callerRole: async () => undefined,
      },
    );
    return { code, out: out.join("\n"), err: err.join("\n") };
  }

  test("refused without proof and with proof on an older commit; merged with proof on the head", async () => {
    const repo = await repoWithBranch({
      "mods/fleet-view/mailbox.js": "x\n",
    });
    // Accepted on the owner's word for the first head; the merge still needs proof on the head it merges.
    expect((await accept(repo, ["--owner-override", "go"])).code).toBe(0);
    moreWork(repo, { "mods/fleet-view/mailbox.js": "y\n" });
    const r1 = await merge(repo);
    expect(r1.code).toBe(1);
    expect(r1.err).toContain("not merged");
    expect(r1.err).toContain("it has no window proof");

    expect((await proof(repo, pictures(["m.png"]), "mailbox")).code).toBe(0);
    moreWork(repo, { "mods/fleet-view/mailbox.js": "z\n" });
    const r2 = await merge(repo);
    expect(r2.code).toBe(1);
    expect(r2.err).toContain("not on the branch head");
    const before = git(repo, "rev-parse", "main");
    expect(before).not.toBe(git(repo, "rev-parse", "fleet/cmd/T1"));

    expect((await proof(repo, pictures(["m.png"]), "mailbox")).code).toBe(0);
    // Seen, but newer than what was accepted: it needs its own accept (task P29.SS2.SH1.T1).
    expect((await merge(repo)).err).toContain("a new accept");
    expect((await accept(repo)).code).toBe(0);
    const r3 = await merge(repo);
    expect(r3.err).not.toContain("not merged");
    expect(r3.code).toBe(0);
    expect(r3.out).toContain("merged T1");
  });

  test("a change touching no page merges as before", async () => {
    const repo = await repoWithBranch({ "docs/notes.md": "words\n" });
    expect((await accept(repo)).code).toBe(0);
    const r = await merge(repo);
    expect(r.code).toBe(0);
    expect(r.out).toContain("merged T1");
  });

  test("the First Mate cannot override the merge gate", async () => {
    const repo = await repoWithBranch({
      "mods/fleet-view/mailbox.js": "x\n",
    });
    const out: string[] = [];
    const err: string[] = [];
    const code = await runShipCommand(
      ["merge", "T1", "--repo", repo, "--owner-override", "go"],
      {
        out: (l) => out.push(l),
        err: (l) => err.push(l),
        env: OWNER_ENV,
        callerRole: async () => "first-mate",
      },
    );
    expect(code).toBe(1);
    expect(err.join("\n")).toContain("only the owner");
  });
});

// Task P10.SS1.SH1.T235: `task accept` and `ship merge` were gated, but a done report reached the
// landing queue through the standing order's automatic accept (P10.SS1.SH1.T229, land.queued with
// no accept), and `berth merge` and the queue's own merge were not gated. Every path is now.
describe("every landing path is gated", () => {
  const page = { "mods/fleet-view/mailbox.js": "x\n" };

  test("a done report with no accept: the standing order accepts nothing and nothing is queued", async () => {
    // The standing order is on, as on the owner's machines (the test preload turns it off).
    const saved = process.env.FLEETCTL_NO_AUTO_APPROVE;
    delete process.env.FLEETCTL_NO_AUTO_APPROVE;
    try {
      await doneReportNotQueued();
    } finally {
      if (saved !== undefined) process.env.FLEETCTL_NO_AUTO_APPROVE = saved;
    }
  });

  async function doneReportNotQueued() {
    const repo = await repoWithBranch(page);
    await markReady(repo, "T1"); // what a Commander's done report does to its Task
    // Its proof is not in question here, only its window proof.
    await appendEvent(repo, {
      kind: "ship.report",
      actor: "cmd-T1",
      data: { state: "done", line: "x", proof: { sha256: "0" } },
    });
    const r = await settleReviews(repo);
    expect(r.accepted).toEqual([]);
    expect(r.waiting.find((w) => w.task === "T1")?.why).toContain(
      "it has no window proof",
    );
    expect(accepted(repo)).toBe(false);
    expect(readLandQueue(repo)).toEqual([]);

    // Nor can anything else put it on the queue.
    await expect(enqueueLanding(repo, "T1")).rejects.toThrow("not queued");
    expect(readLandQueue(repo)).toEqual([]);

    // With proof on the head it is no longer held back for the window.
    expect((await proof(repo, pictures(["m.png"]), "mailbox")).code).toBe(0);
    // The repository lands accepted work (the commissioned charter), so it still waits for `task accept`.
    const r2 = await settleReviews(repo);
    expect(r2.waiting.find((w) => w.task === "T1")?.why).toContain(
      "fleetctl task accept",
    );
    expect(r2.accepted).toEqual([]);
    expect(readLandQueue(repo)).toEqual([]);
  }

  test("berth merge, a merge with --skip-check and the landing queue's merge are refused; no catch-up worker", async () => {
    const repo = await repoWithBranch(page);
    await acceptItem(repo, "T1", "accepted before the gate looked");
    const main0 = git(repo, "rev-parse", "main");

    const out: string[] = [];
    const err: string[] = [];
    expect(
      await berthMain(
        ["merge", "T1", "--repo", repo],
        (l) => out.push(l),
        (l) => err.push(l),
      ),
    ).toBe(1);
    expect(err.join("\n")).toContain("it has no window proof");

    await expect(
      mergeTask(repo, "T1", { skipCheck: "the owner said skip the check" }),
    ).rejects.toThrow("it has no window proof");

    // An entry already on the queue (queued before the gate) is stuck at its merge, never merged.
    mkdirSync(landDir(repo), { recursive: true });
    const at = new Date().toISOString();
    writeFileSync(
      join(landDir(repo), "queue.json"),
      JSON.stringify({
        schema_version: 1,
        entries: [
          {
            task: "T1",
            accepted_at: at,
            state: "queued",
            steps: [],
            catchups: 0,
            warnings: [],
            updated_at: at,
          },
        ],
      }),
    );
    const sent: string[] = [];
    const q = await runLandQueue(repo, {
      dispatchCatchup: async (_r, task) => {
        sent.push(task);
        return "a stand-in worker";
      },
      teardown: async () => "none",
    });
    expect(q.landed).toEqual([]);
    expect(q.stuck[0]?.reason).toContain("it has no window proof");
    expect(sent).toEqual([]);
    expect(git(repo, "rev-parse", "main")).toBe(main0);
  });
});

// Task P30.SS1.SH1.T88: on 25 Dec three accepted Tasks took all their pictures again only because main was merged in.
describe("proof from before a merge of the default branch", () => {
  const MINE = "mods/fleet-view/mailbox.js";
  const TEXT = "one\ntwo\nthree\nfour\nfive\nsix\nseven\n";
  const head = (repo: string) => git(repo, "rev-parse", "fleet/cmd/T1");

  /** T1 changes the mailbox page (and `more`), its proof is taken, and origin holds main. */
  async function proven(more: Record<string, string> = {}): Promise<string> {
    const repo = await repoWithBranch({ [MINE]: TEXT, ...more });
    const origin = `${repo}-origin.git`;
    git(base, "init", "-q", "--bare", "-b", "main", origin);
    git(repo, "remote", "add", "origin", origin);
    git(repo, "push", "-q", "origin", "main");
    git(repo, "fetch", "-q", "origin");
    expect((await proof(repo, pictures(["m.png"]), "mailbox")).code).toBe(0);
    return repo;
  }

  /** Another Task's work lands on origin's main; this machine's own main stays where it was. */
  function mainMoves(repo: string, files: Record<string, string>): void {
    const other = `${repo}-other`;
    if (!existsSync(other))
      git(base, "clone", "-q", `${repo}-origin.git`, other);
    commitFiles(other, files);
    git(other, "push", "-q", "origin", "main");
    git(repo, "fetch", "-q", "origin");
  }

  /** `git merge <what>` on T1's branch; `settle` writes the files by hand before the merge is committed. */
  function mergeIn(
    repo: string,
    what = "origin/main",
    settle?: Record<string, string>,
    message = "Merge remote-tracking branch 'origin/main' into fleet/cmd/T1",
  ): void {
    git(repo, "checkout", "-q", "fleet/cmd/T1");
    if (settle === undefined) git(repo, "merge", "-q", "-m", message, what);
    else {
      spawnSync("git", ["merge", "--no-commit", "--no-ff", what], {
        cwd: repo,
      });
      for (const [f, text] of Object.entries(settle))
        writeFileSync(join(repo, f), text);
      git(repo, "add", ...Object.keys(settle));
      git(repo, "commit", "-q", "-m", message);
    }
    git(repo, "checkout", "-q", "main");
  }

  function refusal(repo: string): string {
    const g = windowGate(repo, "T1");
    if (g.state !== "refused") throw new Error(`the gate is ${g.state}`);
    return g.message;
  }

  test("counts after merges that touch none of the Task's FleetView files, and the Task is queued", async () => {
    const repo = await proven({ "notes.txt": "a\n" });
    const seen = head(repo).slice(0, 7);
    expect((await accept(repo)).code).toBe(0);
    mainMoves(repo, { "mods/fleet-view/dashboard.js": "another Task's\n" });
    mergeIn(repo, "origin/main", undefined, "words that say nothing of main");
    mainMoves(repo, { "src/spend.ts": "x\n" });
    mergeIn(repo);
    await enqueueLanding(repo, "T1", { clashChecked: true });
    expect(readLandQueue(repo).map((e) => e.task)).toEqual(["T1"]);
    const r = await accept(repo);
    expect(r.out).toContain(`mailbox seen on pc on ${seen}`);
    expect(r.out).toContain(`still counts on ${head(repo).slice(0, 7)}`);
  });

  test("counts with origin away, when the merged commit is known here as origin's", async () => {
    const repo = await proven();
    mainMoves(repo, { "docs/a.md": "x\n" });
    mergeIn(repo);
    git(repo, "remote", "set-url", "origin", `${repo}-gone.git`);
    expect(windowGate(repo, "T1").state).toBe("passed");
  });

  test("does not count with origin away, when nobody here can say the merged commit is origin's", async () => {
    const repo = await proven();
    const other = `${repo}-other`;
    git(base, "clone", "-q", `${repo}-origin.git`, other);
    commitFiles(other, { "docs/a.md": "x\n" });
    git(repo, "fetch", "-q", other, "main:refs/heads/theirs");
    mergeIn(repo, "theirs");
    git(repo, "remote", "set-url", "origin", `${repo}-gone.git`);
    const m = refusal(repo);
    expect(m).toContain("docs/a.md");
    expect(m).toContain("could not be fetched");
  });

  test("does not count when this machine's own main was given a commit origin's lacks", async () => {
    const repo = await proven();
    commitFiles(repo, { "docs/a.md": "x\n" });
    mergeIn(repo, "main");
    expect(refusal(repo)).toContain("docs/a.md");
  });

  test("does not count when the merge changes a FleetView file of the Task, even without a conflict", async () => {
    const repo = await proven();
    // The file is on main too, so that both can change it apart.
    const both = await repoWithBranch({ "notes.txt": "x\n" });
    commitFiles(both, { [MINE]: TEXT });
    git(both, "checkout", "-q", "fleet/cmd/T1");
    git(both, "merge", "-q", "-m", "m", "main");
    git(both, "checkout", "-q", "main");
    moreWork(both, { [MINE]: TEXT.replace("one", "ONE") });
    expect((await proof(both, pictures(["m.png"]), "mailbox")).code).toBe(0);
    expect(windowGate(both, "T1").state).toBe("passed");
    commitFiles(both, { [MINE]: TEXT.replace("seven", "SEVEN") });
    mergeIn(both, "main");
    const m = refusal(both);
    expect(m).toContain(`changed ${MINE}`);
    expect(m).toContain("not on the branch head");
    expect(windowGate(repo, "T1").state).toBe("passed");
  });

  test("does not count when a conflict was settled by hand, in any file, and names it", async () => {
    const repo = await proven({ "notes.txt": "mine\n" });
    mainMoves(repo, { "notes.txt": "theirs\n" });
    mergeIn(repo, "origin/main", { "notes.txt": "both\n" });
    const m = refusal(repo);
    expect(m).toContain("by hand");
    expect(m).toContain("notes.txt");
  });

  test("does not count when a merge without a conflict was changed by hand", async () => {
    const repo = await proven();
    mainMoves(repo, { "docs/a.md": "x\n" });
    mergeIn(repo, "origin/main", { [MINE]: "slipped in\n" });
    const m = refusal(repo);
    expect(m).toContain("by hand");
    expect(m).toContain(MINE);
  });

  test("does not count when another branch was merged, whatever the merge's message says", async () => {
    const repo = await proven();
    git(repo, "checkout", "-q", "-b", "side", "main");
    commitFiles(repo, { "docs/side.md": "x\n" });
    git(repo, "checkout", "-q", "main");
    mergeIn(repo, "side");
    expect(refusal(repo)).toContain("docs/side.md");
  });

  test("does not count when a branch was merged that has landed since: it was not the default branch", async () => {
    const repo = await proven();
    const other = `${repo}-other`;
    git(base, "clone", "-q", `${repo}-origin.git`, other);
    git(other, "checkout", "-q", "-b", "side");
    commitFiles(other, { "docs/side.md": "x\n" });
    git(repo, "fetch", "-q", other, "side:refs/heads/side");
    git(other, "checkout", "-q", "main");
    git(other, "merge", "-q", "--no-ff", "-m", "side lands", "side");
    git(other, "push", "-q", "origin", "main");
    git(repo, "fetch", "-q", "origin");
    mergeIn(repo, "side");
    expect(refusal(repo)).toContain("docs/side.md");
  });

  test("does not count when a commit of work lies between, before or after the merge", async () => {
    const repo = await proven();
    moreWork(repo, { "docs/work.md": "x\n" });
    mainMoves(repo, { "docs/a.md": "x\n" });
    mergeIn(repo);
    const m = refusal(repo);
    expect(m).toContain("docs/work.md");
    expect(m).not.toContain("docs/a.md");
  });

  test("does not count when the branch was written anew without the commit of the pictures", async () => {
    const repo = await proven();
    git(repo, "checkout", "-q", "fleet/cmd/T1");
    writeFileSync(join(repo, MINE), "anew\n");
    git(repo, "commit", "-q", "-a", "--amend", "-m", "anew");
    git(repo, "checkout", "-q", "main");
    const m = refusal(repo);
    expect(m).toContain("no longer on the branch");
    expect(m).toContain(MINE);
  });

  test("the owner's word stays for the one commit it was given for", async () => {
    const repo = await repoWithBranch({ [MINE]: TEXT });
    expect((await accept(repo, ["--owner-override", "go"])).code).toBe(0);
    expect(windowGate(repo, "T1").state).toBe("passed");
    commitFiles(repo, { "docs/a.md": "x\n" });
    mergeIn(repo, "main");
    expect(refusal(repo)).toContain("it has no window proof");
  });
});

// Task P30.SS1.SH1.T88: a branch's pages may be taken on two machines, one `task proof` each.
describe("two proofs add up", () => {
  const two = {
    "mods/fleet-view/mailbox.js": "x\n",
    "mods/fleet-view/dashboard.js": "x\n",
  };

  test("each shows one page of the same commit; both together pass, in either order", async () => {
    for (const [a, b] of [
      ["mailbox", "dashboard"],
      ["dashboard", "mailbox"],
    ] as const) {
      const repo = await repoWithBranch(two);
      expect((await proof(repo, pictures(["a.png"]), a)).code).toBe(0);
      const r1 = await accept(repo);
      expect(r1.code).toBe(1);
      expect(r1.err).toContain(`does not show the ${b} page`);
      expect((await proof(repo, pictures(["b.png"]), b)).code).toBe(0);
      const r2 = await accept(repo);
      expect(r2.code).toBe(0);
      expect(r2.out).toContain(`${a} seen on pc`);
      expect(r2.out).toContain(`${b} seen on pc`);
    }
  });

  test("a proof that a later commit made old adds nothing, and the refusal says why", async () => {
    const repo = await repoWithBranch(two);
    expect((await proof(repo, pictures(["a.png"]), "mailbox")).code).toBe(0);
    moreWork(repo, { "mods/fleet-view/dashboard.js": "y\n" });
    expect((await proof(repo, pictures(["b.png"]), "dashboard")).code).toBe(0);
    const r = await accept(repo);
    expect(r.code).toBe(1);
    expect(r.err).toContain("does not show the mailbox page");
    expect(r.err).toContain("changed mods/fleet-view/dashboard.js");
  });

  test("one from before a plain merge of main and one from after it add up", async () => {
    const repo = await repoWithBranch(two);
    expect((await proof(repo, pictures(["a.png"]), "mailbox")).code).toBe(0);
    commitFiles(repo, { "docs/a.md": "x\n" });
    git(repo, "checkout", "-q", "fleet/cmd/T1");
    git(repo, "merge", "-q", "-m", "m", "main");
    git(repo, "checkout", "-q", "main");
    expect((await proof(repo, pictures(["b.png"]), "dashboard")).code).toBe(0);
    expect(windowGate(repo, "T1").state).toBe("passed");
  });
});

test("notOwner: berths, agent terminals and agent harnesses are not the owner", () => {
  expect(notOwner({ env: {} })).toBeNull();
  expect(notOwner({ env: {}, role: "shell" })).toBeNull();
  expect(notOwner({ env: {}, role: "first-mate" })).toContain("first-mate");
  expect(notOwner({ env: {}, berth: "/b" })).toContain("isolated copy");
  expect(notOwner({ env: { FLEET_AGENT: "x" } })).toContain("FLEET_AGENT");
  // No variable set is not enough: the programs above it say it too (src/owner-hand.ts).
  expect(notOwner({ env: {}, unsigned: "started by claude" })).toContain(
    "claude",
  );
});
