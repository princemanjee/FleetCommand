// Step 5, part 3 (spec part 4.7, ticket 40): the archive is committed and pushed in a private
// repository; else it stays out of git, is copied to the other machines and one question is held.
// Throwaway fleet home and repositories; FLEETCTL_REPO_VISIBILITY stands in for GitHub.
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { publishArchive, settleArchiveAnswer } from "../src/archive-publish.ts";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { writeSpacedockRegistry } from "../src/fleet-home.ts";
import { PROTOCOL_GENERATION } from "../src/herdr/types.ts";
import { answerHold } from "../src/hold.ts";
import { folderSide } from "../src/private-share.ts";
import { runProjectDeregister } from "../src/project-deregister.ts";
import { markDeregistered } from "../src/project-marks.ts";
import type { ProjectRun } from "../src/project-runs.ts";
import { publicPushProblem } from "../src/repo-visibility.ts";

setDefaultTimeout(60_000);

const KEYS = [
  "FLEET_HOME",
  "HC_SOCKET",
  "FLEETCTL_REPO_VISIBILITY",
  "GIT_AUTHOR_NAME",
  "GIT_AUTHOR_EMAIL",
  "GIT_COMMITTER_NAME",
  "GIT_COMMITTER_EMAIL",
] as const;
const ARCHIVE = ".fleet-archive/2027-01-02";

let had: Record<string, string | undefined>;
let base: string;
let origin: string;
let project: string;

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
  });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

beforeEach(() => {
  had = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  base = realpathSync(mkdtempSync(join(tmpdir(), "publish-")));
  process.env.FLEET_HOME = join(base, "home");
  for (const who of ["AUTHOR", "COMMITTER"]) {
    process.env[`GIT_${who}_NAME`] = "t";
    process.env[`GIT_${who}_EMAIL`] = "t@example.invalid";
  }
  origin = join(base, "origin.git");
  project = join(base, "demo");
  git(base, "init", "-q", "--bare", "-b", "main", origin);
  git(base, "clone", "-q", origin, project);
  git(project, "checkout", "-q", "-b", "main");
  writeFileSync(join(project, "README.md"), "# demo\n");
  git(project, "add", "README.md");
  git(project, "commit", "-q", "-m", "init");
  git(project, "push", "-q", "-u", "origin", "main");
  commission(project, { fleetHome: join(base, "home") });
  if (git(project, "status", "--porcelain") !== "") {
    git(project, "add", "-A");
    git(project, "commit", "-q", "-m", "commission");
    git(project, "push", "-q");
  }
  // What the earlier steps of the run leave behind.
  const session = join(project, ARCHIVE, "sessions", "one", "T1");
  mkdirSync(session, { recursive: true });
  writeFileSync(join(project, ".fleet-archive", ".gitignore"), "*\n");
  writeFileSync(join(project, ARCHIVE, "README.md"), "private\n");
  writeFileSync(join(project, ARCHIVE, "team-chat.jsonl"), "{}\n");
  writeFileSync(join(session, "s.jsonl"), "{}\n");
});

afterEach(async () => {
  await new Promise((done) => (core ? core.close(done) : done(undefined)));
  core = undefined;
  for (const k of KEYS) {
    if (had[k] === undefined) delete process.env[k];
    else process.env[k] = had[k];
  }
  rmSync(base, { recursive: true, force: true, maxRetries: 10 });
});

const run = (): ProjectRun => ({
  id: "deregister-20270102030405-abcdef",
  workflow: "deregister",
  project: "demo",
  projectPath: project,
  askedBy: "owner",
  createdAt: "2027-01-02T03:04:05.000Z",
  input: {},
  steps: [],
});

const noOthers = { others: async () => {} };

async function fleetctl(...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const cwd = process.cwd();
  process.chdir(project);
  try {
    const code = await main(
      args,
      (l) => out.push(l),
      (l) => err.push(l),
    );
    return { code, out: out.join("\n"), err: err.join("\n") };
  } finally {
    process.chdir(cwd);
  }
}

async function heldId() {
  const r = await fleetctl("hold", "list", "--json");
  const found = r.out.match(/[A-Z0-9.]+\.T\d+\.D\d+/);
  if (!found) throw new Error(`no hold: ${r.out}${r.err}`);
  return found[0];
}

/** A terminal core on its own socket with no terminal and no other machine. */
async function standInCore() {
  const socket =
    process.platform === "win32"
      ? `\\\\.\\pipe\\publish-${process.pid}-${Date.now()}`
      : join("/tmp", `publish-${process.pid}-${Date.now()}.sock`);
  const server = net.createServer((s) => {
    s.on("error", () => {});
    let had = "";
    s.on("data", (d) => {
      had += d;
      const lines = had.split("\n");
      had = lines.pop() as string;
      for (const l of lines) {
        const { id, method } = JSON.parse(l);
        const result =
          method === "terminal.list"
            ? { terminals: [] }
            : { generation: PROTOCOL_GENERATION, machines: [] };
        s.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
      }
    });
  });
  await new Promise<void>((ready) => server.listen(socket, ready));
  process.env.HC_SOCKET = socket;
  return server;
}

const ARCHIVE_DIR = ".fleet-archive";
let core: net.Server | undefined;

/** A whole `project deregister` of the throwaway project, run to its end. */
async function deregister() {
  rmSync(join(project, ARCHIVE_DIR), { recursive: true });
  core = await standInCore();
  const said: string[] = [];
  const say = (l: string) => said.push(l);
  await runProjectDeregister(
    ["demo", "--confirm", "demo"],
    { out: say, err: say },
    { carry: async () => "t7" },
  );
  const id = said.join("\n").match(/deregister-\d+-[0-9a-f]+/)?.[0] as string;
  return { id, on: (await fleetctl("project", "go-on", id)).out };
}

const runInput = (id: string) =>
  JSON.parse(
    readFileSync(join(base, "home", "project-runs", `${id}.json`), "utf8"),
  ).input as Record<string, unknown>;

const answerPush = async () =>
  fleetctl("answer", await heldId(), "--option", "2", "--by", "fleet-admiral");

const inMain = (where: string) =>
  git(where, "ls-tree", "-r", "--name-only", "main", "--", ".fleet-archive");

describe("a private repository", () => {
  test("the archive is in a commit on main and pushed, with no question", async () => {
    process.env.FLEETCTL_REPO_VISIBILITY = "private";

    const line = await publishArchive(run(), noOthers);
    // A step must be safe to run twice.
    await publishArchive(run(), noOthers);

    expect(line).toBe("committed on main and pushed");
    expect(inMain(origin).split("\n")).toEqual([
      `${ARCHIVE}/README.md`,
      `${ARCHIVE}/sessions/one/T1/s.jsonl`,
      `${ARCHIVE}/team-chat.jsonl`,
    ]);
    expect(
      git(project, "rev-list", "--count", "main", "--", ".fleet-archive"),
    ).toBe("1");
    expect((await fleetctl("hold", "list")).out).not.toContain(
      "De-registering",
    );
  });

  test("a repository with no commit is told in a sentence, and the folder stays out of git", async () => {
    process.env.FLEETCTL_REPO_VISIBILITY = "private";
    const empty = join(base, "empty");
    git(base, "init", "-q", "-b", "main", empty);
    mkdirSync(join(empty, ARCHIVE), { recursive: true });
    writeFileSync(join(empty, ".fleet-archive", ".gitignore"), "*\n");
    writeFileSync(join(empty, ARCHIVE, "README.md"), "private\n");

    const line = await publishArchive(
      { ...run(), projectPath: empty },
      noOthers,
    );

    expect(line).toBe(
      `not committed: this repository has no commit yet; the archive stays in ${ARCHIVE}, out of git`,
    );
    expect(git(empty, "status", "--porcelain")).toBe("");
  });
});

for (const [answer, words] of [
  ["public", "is PUBLIC"],
  ["unknown", "could not be confirmed private"],
] as const)
  describe(`a repository that GitHub calls ${answer}`, () => {
    beforeEach(() => {
      process.env.FLEETCTL_REPO_VISIBILITY = answer;
    });

    test("nothing to commit, one question with two options, copied to the other machine", async () => {
      const other = join(base, "other");
      mkdirSync(other);

      await publishArchive(run(), {
        others: (_project, _root, use) =>
          use([{ name: "two", side: folderSide(other) }]),
      });
      await publishArchive(run(), noOthers);

      expect(git(project, "status", "--porcelain")).toBe("");
      expect(inMain(origin)).toBe("");
      const list = (await fleetctl("hold", "list")).out;
      expect(list).toContain("De-registering demo. Its repository");
      expect(list).toContain(words);
      expect(list).toContain(
        "The archive holds 2 chats and the retrospective.",
      );
      expect(list).toContain("Keep it out of git");
      expect(list).toContain("Commit and push it");
      expect(list.match(/De-registering demo/g)).toHaveLength(1);
      expect(
        readFileSync(
          join(other, ARCHIVE, "sessions", "one", "T1", "s.jsonl"),
          "utf8",
        ),
      ).toBe("{}\n");
      expect(
        readFileSync(join(other, ".fleet-archive", ".gitignore"), "utf8"),
      ).toBe("*\n");
    });

    test("the whole de-registration ends, with nothing to commit and the question held", async () => {
      const { on } = await deregister();

      expect(on).toMatch(/Archiving the chats +done .*kept out of git/);
      expect(on).toMatch(/Off the lists +done/);
      expect(git(project, "status", "--porcelain")).toBe("");
      const list = (await fleetctl("hold", "list")).out;
      expect(list).toContain("De-registering demo. Its repository");
      expect(list).toContain("Commit and push it");
    });

    test("the owner's push is noted on the run, for its later pushes", async () => {
      const { id } = await deregister();
      expect(runInput(id).publicPush).toBeUndefined();

      const a = await answerPush();

      expect(a.out).toContain("committed on main and pushed");
      expect(a.out).toContain("this approval is kept on this machine only");
      expect(runInput(id).publicPush).toBe(true);
    });

    test("the First Mate's push is neither made nor noted on the run", async () => {
      const { id } = await deregister();
      const held = await heldId();
      await answerHold(project, {
        id: held,
        option: "2",
        words: "Commit and push it",
        by: "first-mate",
      });

      await settleArchiveAnswer(project, held);

      expect(runInput(id).publicPush).toBeUndefined();
      expect(inMain(origin)).toBe("");
    });

    test("a push that fails is said to be owed and is made when the run goes on", async () => {
      const { id } = await deregister();
      const hook = join(origin, "hooks", "pre-receive");
      writeFileSync(hook, "#!/bin/sh\nexit 1\n", { mode: 0o755 });

      const a = await answerPush();

      expect(a.out).toContain("still owed");
      expect((await fleetctl("project", "runs")).out).toMatch(
        /Archiving the chats .*still owed/,
      );
      const refused = await fleetctl("project", "go-on", id);
      expect(refused.out).toMatch(/Archiving the chats +done .*still owed/);
      expect(inMain(origin)).toBe("");

      rmSync(hook);
      const on = await fleetctl("project", "go-on", id);

      expect(on.out).toMatch(
        /Archiving the chats +done .*committed on main and pushed/,
      );
      expect(on.out).not.toContain("still owed");
      expect(inMain(origin)).toContain(`${ARCHIVE_DIR}/`);
    });

    test("a hand-made commit of the folder is not pushed, in words", () => {
      git(project, "add", "-f", ARCHIVE);
      git(project, "commit", "-q", "-m", "by hand");

      const said = publicPushProblem(project, ["refs/heads/main"]);

      expect(said).toContain("of the chat archive");
      expect(said).toContain("Decisions page");
    });

    test("fleetctl git push of the folder is refused in words", async () => {
      git(project, "add", "-f", ARCHIVE);
      git(project, "commit", "-q", "-m", "by hand");

      for (const push of [["push"], ["push", "-q", "origin", "HEAD:main"]]) {
        const r = await fleetctl("git", "--secret", "none", "--", ...push);

        expect(r.code).toBe(1);
        expect(r.err).toContain("of the chat archive");
      }
      expect(inMain(origin)).toBe("");
    });

    test("the question stays listed once the project is off the lists", async () => {
      await publishArchive(run(), noOthers);
      const home = join(base, "home");
      writeSpacedockRegistry(home, []);
      markDeregistered(
        home,
        { name: "demo", path: project },
        { publicPush: false },
      );

      const r = await fleetctl("bearings", "--json");

      expect(r.out).toContain("De-registering demo. Its repository");
    });

    test("answered push by the owner, the commit and the push are made", async () => {
      await publishArchive(run(), noOthers);
      const id = await heldId();
      const a = await fleetctl(
        "answer",
        id,
        "--option",
        "2",
        "--by",
        "fleet-admiral",
      );
      expect(a.err).toBe("");

      expect(inMain(origin)).toContain(`${ARCHIVE}/team-chat.jsonl`);
    });

    test("answered keep, nothing is committed", async () => {
      await publishArchive(run(), noOthers);
      const id = await heldId();
      await fleetctl("answer", id, "--option", "1", "--by", "fleet-admiral");

      expect(inMain(origin)).toBe("");
      expect(existsSync(join(project, ARCHIVE, "team-chat.jsonl"))).toBe(true);
    });
  });
