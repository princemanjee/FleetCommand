import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commitDecisions } from "../src/decision-files.ts";
import { emptyPlan } from "../src/plan-command.ts";
import { serializePlan } from "../src/plan-store.ts";
import { askGitHub, findGh, keepOutOfGit } from "../src/repo-visibility.ts";

const before = process.env.FLEETCTL_REPO_VISIBILITY;
afterEach(() => {
  if (before === undefined) delete process.env.FLEETCTL_REPO_VISIBILITY;
  else process.env.FLEETCTL_REPO_VISIBILITY = before;
});

function git(dir: string, ...args: string[]): string {
  const r = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

/** A checkout with a GitHub origin and a committed plan, as GambitFighters. */
function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), "t92-"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "t");
  git(dir, "remote", "add", "origin", "https://github.com/o/r.git");
  mkdirSync(join(dir, ".fleet-plan"));
  writeFileSync(
    join(dir, ".fleet-plan", "plan.json"),
    serializePlan(emptyPlan("GambitFighters")),
  );
  mkdirSync(join(dir, ".fleet-decisions"));
  writeFileSync(join(dir, ".fleet-decisions", "d.json"), "{}\n");
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "plan");
  return dir;
}

const tracked = (dir: string) => git(dir, "ls-files", "--", ".fleet-plan");

describe("T92: gh is found when it is not on PATH", () => {
  const none = () => null;
  test("PATH first", () => {
    expect(
      findGh(
        {},
        () => "/x/gh",
        () => false,
      ),
    ).toBe("/x/gh");
  });
  test("the usual install paths", () => {
    for (const p of [
      "/opt/homebrew/bin/gh",
      "/usr/local/bin/gh",
      join("C:\\Program Files", "GitHub CLI", "gh.exe"),
    ])
      expect(
        findGh({ ProgramFiles: "C:\\Program Files" }, none, (f) => f === p),
      ).toBe(p);
  });
  test("nowhere: the bare name", () => {
    expect(findGh({}, none, () => false)).toBe("gh");
  });
});

describe("T92: what the lookup answers", () => {
  const ask = (gh: [number | null, string], curl: [number, string]) =>
    askGitHub("o/r", (cmd) => {
      const [status, stdout] = cmd === "curl" ? curl : gh;
      return { status, stdout };
    });
  test("no gh and a 404 from the public API: private", () => {
    expect(ask([null, ""], [0, '{"message":"Not Found"}\n404'])).toBe(
      "private",
    );
  });
  test("no gh and a 200 public answer: public, as before", () => {
    expect(ask([null, ""], [0, '{"private":false}\n200'])).toBe("public");
  });
  test("no network or a rate limit: unknown", () => {
    expect(ask([null, ""], [6, "\n000"])).toBe("unknown");
    expect(ask([null, ""], [0, "{}\n403"])).toBe("unknown");
  });
});

describe("T92: no answer from GitHub changes nothing", () => {
  test("tracked files stay tracked, nothing is ignored or committed", () => {
    const dir = repo();
    const exclude = join(dir, ".git", "info", "exclude");
    const text = readFileSync(exclude, "utf8");
    const head = git(dir, "rev-parse", "HEAD");
    writeFileSync(join(dir, ".fleet-plan", "plan.json"), '{"a":1}\n');
    process.env.FLEETCTL_REPO_VISIBILITY = "unknown";
    const c = commitDecisions(dir);
    expect(c.committed).toBe(false);
    expect(c.line).toStartWith("skipped");
    expect(tracked(dir)).toBe(".fleet-plan/plan.json");
    expect(git(dir, "rev-parse", "HEAD")).toBe(head);
    expect(readFileSync(exclude, "utf8")).toBe(text);
  });
});

describe("T92: a private repository already hit shares again", () => {
  test("fleetctl's ignore lines go and the plan is committed", () => {
    const dir = repo();
    const exclude = join(dir, ".git", "info", "exclude");
    writeFileSync(exclude, "mine\n");
    keepOutOfGit(dir);
    git(dir, "commit", "-q", "-m", "untracked by the defect");
    expect(tracked(dir)).toBe("");
    process.env.FLEETCTL_REPO_VISIBILITY = "private";
    expect(commitDecisions(dir).committed).toBe(true);
    expect(tracked(dir)).toBe(".fleet-plan/plan.json");
    expect(readFileSync(exclude, "utf8")).toBe("mine\n");
  });
});
