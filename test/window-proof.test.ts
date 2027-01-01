// Tasks P10.SS1.SH1.T233 and P30.SS2.SH1.T5: the landing gate for FleetView. `task accept`, `ship merge`,
// `berth merge` and the landing queue refuse a Task whose branch changes FleetView (or a src/ file a FleetView
// page reads through) until the whole-app check's own result covers the branch's head commit; a change touching
// no page is not gated; pictures recorded by hand pass nothing; only the owner passes --owner-override, and it is
// recorded. What a result is, and what it leaves open, is in test/window-check-result.test.ts.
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
import { appendEvent, ledgerPath, readLedger } from "../src/ledger.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import {
  acceptItem,
  addItem,
  findItem,
  markReady,
  requirePlan,
  setLandsWith,
} from "../src/plan-store.ts";
import { settleReviews } from "../src/review-close.ts";
import { runShipCommand } from "../src/ship-cli.ts";
import { mergeTask } from "../src/ship-merge.ts";
import { PAGE_LINES } from "../src/window-check-list.ts";
import { provePicture, type ReadLine } from "../src/window-check-proof.ts";
import {
  ANY_PAGE,
  branchChange,
  fleetViewPages,
  gatedFiles,
  notOwner,
  PAGE_READS,
  pictureSize,
  proofPath,
  readProofs,
  requiredPages,
  VIEW_PAGES,
  WINDOW_REFUSED_EVENT,
  windowGate,
} from "../src/window-proof.ts";
import { runTaskAccept, runTaskProof } from "../src/window-proof-cli.ts";
import { checkBranch } from "./window-check-run.ts";

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-wproof-")));
process.env.FLEET_HOME = join(base, "home");
afterAll(() => rmSync(base, { recursive: true, force: true }));

const OWNER_ENV: Record<string, string> = {};
/** A page's own file, and what the gate says while nothing has checked it. */
const BUGS = { "mods/fleet-view/bugsview.js": "x\n" };
const NOT_RUN = "the check has not run on this commit";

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
  task = "T1",
) {
  const x = io(repo, env);
  const code = await runTaskAccept([task, "checked", "it", ...extra], x.o);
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
    expect(r.err).not.toContain("whole-app check");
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
describe("a branch with two merge bases", () => {
  /**
   * T1 changes `own`, takes main's later work, and holds a branch that main merged by itself. main and T1 then
   * have two merge bases: a diff from either one lists what came in with the other.
   */
  async function twoBases(own: Record<string, string>): Promise<string> {
    const repo = await repoWithBranch(own);
    git(repo, "checkout", "-q", "-b", "other", "main");
    commitFiles(repo, { "src/plan-command.ts": "o\n" });
    git(repo, "checkout", "-q", "main");
    commitFiles(repo, { "src/plan-store.ts": "m\n" });
    const mainBefore = git(repo, "rev-parse", "main");
    git(repo, "checkout", "-q", "fleet/cmd/T1");
    git(repo, "merge", "-q", "--no-edit", mainBefore);
    git(repo, "merge", "-q", "--no-edit", "other");
    git(repo, "checkout", "-q", "main");
    git(repo, "merge", "-q", "--no-ff", "--no-edit", "other");
    const bases = git(repo, "merge-base", "--all", "main", "fleet/cmd/T1");
    expect(bases.split("\n")).toHaveLength(2);
    return repo;
  }

  test("is asked for the files it changed and no others", async () => {
    const repo = await twoBases({ "notes.txt": "n\n" });
    expect(branchChange(repo, "T1").files).toEqual(["notes.txt"]);
    expect(windowGate(repo, "T1").state).toBe("not-gated");
  });

  test("a file it did change is still asked for", async () => {
    const repo = await twoBases(BUGS);
    expect(branchChange(repo, "T1").files).toEqual(Object.keys(BUGS));
    const g = windowGate(repo, "T1");
    expect(g.state === "refused" && g.gated.map((x) => x.file)).toEqual(
      Object.keys(BUGS),
    );
  });

  test("that does not merge cleanly is counted from where it left main", async () => {
    const repo = await repoWithBranch(BUGS);
    commitFiles(repo, { "mods/fleet-view/bugsview.js": "main's own\n" });
    expect(branchChange(repo, "T1").files).toEqual(Object.keys(BUGS));
    expect(windowGate(repo, "T1").state).toBe("refused");
  });
});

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

const accepted = (repo: string, task = "T1") =>
  findItem(requirePlan(repo), task).accepted !== undefined;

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

  test("every page named is a page of the check", () => {
    const ids = new Set([ANY_PAGE, ...PAGE_LINES.map((l) => l.page)]);
    const named = [
      ...Object.values(VIEW_PAGES).flat(),
      ...PAGE_READS.flatMap((r) => r.pages("src/x.ts")),
    ];
    expect(named.filter((p) => !ids.has(p))).toEqual([]);
  });

  test("a FleetView file of certain pages is there, and names the pages of each page file that imports it", () => {
    const mod = join(import.meta.dir, "..", "mods", "fleet-view");
    const wrong: string[] = [];
    for (const [file, pages] of Object.entries(VIEW_PAGES)) {
      if (!existsSync(join(mod, file))) wrong.push(`${file} is gone`);
      for (const other of readdirSync(mod).filter((f) => f.endsWith(".js"))) {
        if (other === file) continue;
        const text = readFileSync(join(mod, other), "utf8");
        if (!text.includes(`from "./${file}"`)) continue;
        if (other === "lib.js")
          wrong.push(`${file} is in every page (lib.js imports it)`);
        for (const p of VIEW_PAGES[other] ?? [])
          if (!pages.includes(p))
            wrong.push(`${other} imports ${file}, so it is on ${p} too`);
      }
    }
    expect(wrong).toEqual([]);
  });

  test("a file nobody listed is shared: every page", () => {
    expect(fleetViewPages("mods/fleet-view/brandnew.js")).toEqual([ANY_PAGE]);
    expect(fleetViewPages("mods/fleet-view/icons/bugsview.js")).toEqual([
      ANY_PAGE,
    ]);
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
      "src/bugs-cli.ts",
    ]);
    expect(g.map((x) => x.pages[0])).toEqual([
      "mailbox",
      ANY_PAGE,
      "project-board",
      ANY_PAGE,
      "spend",
      ANY_PAGE,
      "decisions",
      "chat",
      "mailbox",
      ANY_PAGE,
      ANY_PAGE,
      "bugs",
    ]);
    // One shared file among them means every page.
    expect(requiredPages(g)).toBeUndefined();
    expect(
      requiredPages(
        gatedFiles(["mods/fleet-view/boardview.js", "src/bugs.ts"]),
      ),
    ).toEqual(["project-board", "bugs"]);
    expect(
      gatedFiles([
        "docs/development.md",
        "docs/supervisor-contract.md",
        "src/supervisor-contract.generated.ts",
        "src/window-proof.ts",
        "src/window-proof-cli.ts",
        "src/window-check-result.ts",
        "dev/window-check-known-faults.json",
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
  test("refused without the check, naming the pages, the buttons and the commit", async () => {
    const repo = await repoWithBranch(BUGS);
    const head = git(repo, "rev-parse", "fleet/cmd/T1").slice(0, 7);
    const r = await accept(repo);
    expect(r.code).toBe(1);
    expect(r.err).toContain("not accepted");
    expect(r.err).toContain("mods/fleet-view/bugsview.js");
    expect(r.err).toContain(`its commit ${head}: ${NOT_RUN}`);
    expect(r.err).toContain(
      "pages not checked: Bugs, Bugs (plain look), Bugs (plain look, dark mode)",
    );
    expect(r.err).toContain("buttons not pressed: Bugs: ");
    expect(r.err).toContain("--page bugs");
    expect(accepted(repo)).toBe(false);
    // The whole list is in the ledger; the words name the first few.
    const said = readLedger(ledgerPath(repo)).records.find(
      (x) => x.kind === WINDOW_REFUSED_EVENT,
    )?.data;
    expect(said?.not_checked).toEqual(["bugs", "bugs@plain", "bugs@dark"]);
    expect((said?.not_pressed as string[]).length).toBe(7);
  });

  test("pictures made by hand pass nothing, whatever pages are typed beside them", async () => {
    const repo = await repoWithBranch(BUGS);
    const all = PAGE_LINES.map((l) => l.page).join(",");
    expect((await proof(repo, pictures(["bugs.png"]), all)).code).toBe(0);
    const r = await accept(repo);
    expect(r.code).toBe(1);
    expect(r.err).toContain("Pictures recorded by hand are on the Task");
    expect(r.err).toContain("pages not checked: Bugs");
    expect(accepted(repo)).toBe(false);
  });

  test("a result of an older commit is refused, after a plain merge of main too; one of the head passes", async () => {
    const repo = await repoWithBranch(BUGS);
    await checkBranch(repo, { pages: ["bugs"] });
    expect(windowGate(repo, "T1").state).toBe("passed");
    commitFiles(repo, { "docs/a.md": "x\n" });
    git(repo, "checkout", "-q", "fleet/cmd/T1");
    git(repo, "merge", "-q", "-m", "m", "main");
    git(repo, "checkout", "-q", "main");
    const r1 = await accept(repo);
    expect(r1.code).toBe(1);
    expect(r1.err).toContain(NOT_RUN);
    expect(accepted(repo)).toBe(false);

    await checkBranch(repo, { pages: ["bugs"], machine: "pc" });
    const r2 = await accept(repo);
    // This Task was never reported done with a proof, and the accept says so (task P29.SS2.SH1.T1).
    expect(r2.err).toBe(
      "fleetctl task: warning: T1 is a build Task with no done report on this machine, so nothing shows that it works; accepted all the same, by the owner's own hand",
    );
    expect(r2.code).toBe(0);
    expect(r2.out).toContain("window check: commit ");
    expect(r2.out).toContain(" on pc: ");
    expect(accepted(repo)).toBe(true);

    // Kept on the Task by the check itself, with the place of its pictures.
    const notes = (findItem(requirePlan(repo), "T1").notes ?? [])
      .map((x) => x.text)
      .filter((x) => x.startsWith("Whole-app check: "));
    expect(notes.length).toBe(2);
    const folder = notes[1]?.split("Pictures: ")[1] ?? "";
    expect(readdirSync(folder).sort()).toEqual([
      "bugs-10s.png",
      "bugs@dark-10s.png",
      "bugs@plain-10s.png",
    ]);
  });

  test("a shared file needs every page, and the frame's own buttons", async () => {
    const repo = await repoWithBranch({ "mods/fleet-view/lib.js": "x\n" });
    await checkBranch(repo, { pages: ["bugs"] });
    const r = await accept(repo);
    expect(r.code).toBe(1);
    expect(r.err).toContain("pages not checked: Dashboard");
    expect(r.err).not.toContain("--page");
    await checkBranch(repo);
    expect((await accept(repo)).code).toBe(0);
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
    expect(r.err).toContain("--page spend,dashboard,project-overview");
  });

  test("a Task whose work is in another Task's branch needs that branch checked", async () => {
    const repo = await repoWithBranch(BUGS);
    await addItem(repo, { level: "task", id: "T2", parent: "S1", title: "T2" });
    await setLandsWith(repo, "T2", "T1");
    const no = await accept(repo, [], undefined, "T2");
    expect(no.code).toBe(1);
    expect(no.err).toContain("T1 changes FleetView");
    expect(accepted(repo, "T2")).toBe(false);
    await checkBranch(repo, { pages: ["bugs"] });
    expect((await accept(repo, [], undefined, "T2")).code).toBe(0);
  });

  test("a branch at the same commit as another's shares its result, and both Tasks say so", async () => {
    const repo = await repoWithBranch(BUGS);
    await addItem(repo, { level: "task", id: "T2", parent: "S1", title: "T2" });
    git(repo, "branch", "fleet/cmd/T2", "fleet/cmd/T1");
    await checkBranch(repo, { pages: ["bugs"] });
    for (const t of ["T1", "T2"]) {
      expect(windowGate(repo, t).state).toBe("passed");
      expect(
        findItem(requirePlan(repo), t).notes?.some((x) =>
          x.text.startsWith("Whole-app check: "),
        ),
      ).toBe(true);
    }
  });

  test("only the owner passes --owner-override, and it is recorded", async () => {
    const repo = await repoWithBranch(BUGS);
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

  test("the owner's word stays for the one commit it was given for", async () => {
    const repo = await repoWithBranch(BUGS);
    expect((await accept(repo, ["--owner-override", "go"])).code).toBe(0);
    expect(windowGate(repo, "T1").state).toBe("passed");
    moreWork(repo, { "docs/a.md": "x\n" });
    expect(windowGate(repo, "T1").state).toBe("refused");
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
    const kept = await proof(repo, good, "mailbox");
    expect(kept.code).toBe(0);
    expect(kept.out).toContain("they do not pass the landing gate");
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

  test("refused without the check on the head; merged with it", async () => {
    const repo = await repoWithBranch(BUGS);
    // Accepted on the owner's word for the first head; the merge still needs the check on the head it merges.
    expect((await accept(repo, ["--owner-override", "go"])).code).toBe(0);
    moreWork(repo, { "mods/fleet-view/bugsview.js": "y\n" });
    const r1 = await merge(repo);
    expect(r1.code).toBe(1);
    expect(r1.err).toContain("not merged");
    expect(r1.err).toContain(NOT_RUN);
    const before = git(repo, "rev-parse", "main");
    expect(before).not.toBe(git(repo, "rev-parse", "fleet/cmd/T1"));

    await checkBranch(repo, { pages: ["bugs"] });
    // Checked, but newer than what was accepted: it needs its own accept (task P29.SS2.SH1.T1).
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
    const repo = await repoWithBranch(BUGS);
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
    const repo = await repoWithBranch(BUGS);
    await markReady(repo, "T1"); // what a Commander's done report does to its Task
    // Its proof is not in question here, only the check of its pages.
    await appendEvent(repo, {
      kind: "ship.report",
      actor: "cmd-T1",
      data: { state: "done", line: "x", proof: { sha256: "0" } },
    });
    const r = await settleReviews(repo);
    expect(r.accepted).toEqual([]);
    expect(r.waiting.find((w) => w.task === "T1")?.why).toContain(NOT_RUN);
    expect(accepted(repo)).toBe(false);
    expect(readLandQueue(repo)).toEqual([]);

    // Nor can anything else put it on the queue.
    await expect(enqueueLanding(repo, "T1")).rejects.toThrow("not queued");
    expect(readLandQueue(repo)).toEqual([]);

    // With the check on the head it is no longer held back for its pages.
    await checkBranch(repo, { pages: ["bugs"] });
    // The repository lands accepted work (the commissioned charter), so it still waits for `task accept`.
    const r2 = await settleReviews(repo);
    expect(r2.waiting.find((w) => w.task === "T1")?.why).toContain(
      "fleetctl task accept",
    );
    expect(r2.accepted).toEqual([]);
    expect(readLandQueue(repo)).toEqual([]);
  }

  test("berth merge, a merge with --skip-check and the landing queue's merge are refused; no catch-up worker", async () => {
    const repo = await repoWithBranch(BUGS);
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
    expect(err.join("\n")).toContain(NOT_RUN);

    await expect(
      mergeTask(repo, "T1", { skipCheck: "the owner said skip the check" }),
    ).rejects.toThrow(NOT_RUN);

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
    expect(q.stuck[0]?.reason).toContain(NOT_RUN);
    expect(sent).toEqual([]);
    expect(git(repo, "rev-parse", "main")).toBe(main0);
  });
});

// The reader takes an agent's round icon before a name for a bullet, and the name's box grows as tall as the icon.
describe("an agent's icon is not part of its name", () => {
  const line = (
    text: string,
    x: number,
    y: number,
    w: number,
    h: number,
  ): ReadLine => ({ text, x, y, w, h, sure: 1 });
  const over = (a: ReadLine, b: ReadLine) =>
    provePicture(
      { width: 1900, height: 986, lines: [a, b], whole: [a, b] },
      { head: "Templates", words: ["cmd-site-1"], all: ["cmd-site-1"] },
    ).wrong.filter((w) => w.includes("lie over each other"));
  // The side list of Templates in the plain look: f73a3005 (two runs), and b736f53a with the same pixels.
  const name = line("• cmd-site-1", 86, 380, 94, 29);
  const tags = line("PC CC • ?", 107, 402, 63, 17);

  test("the name's tall box does not reach into the tags under it", () => {
    expect(over(name, tags)).toEqual([]);
    expect(over(tags, name)).toEqual([]);
  });

  test("the same two boxes of b736f53a's reading at a larger size", () => {
    expect(
      over(
        line("• cmd-site-1", 107, 471, 118, 42),
        line("PC CC • ?", 134, 503, 82, 21),
      ),
    ).toEqual([]);
  });

  test("a text drawn over that name, or over its lower half, is still found", () => {
    expect(
      over(name, line("A label drawn over it", 107, 388, 120, 12)),
    ).toHaveLength(1);
    expect(
      over(name, line("A label drawn over it", 107, 394, 120, 12)),
    ).toHaveLength(1);
    // The overlap the check puts in at every run: a box of the same size, a little lower.
    expect(
      over(name, { ...name, text: "A label drawn over it", x: 90, y: 382 }),
    ).toHaveLength(1);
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
