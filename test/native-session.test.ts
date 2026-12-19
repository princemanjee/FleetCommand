// Task P16.SS1.SH1.T1: dispatch records each Commander's native session (ship.session).
import { afterAll, describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findShipClass } from "../src/adapters.ts";
import {
  findCodexRollout,
  findOpencodeSession,
  planSession,
  waitForSession,
} from "../src/native-session.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-session-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

describe("the resume entry of each class", () => {
  test("Claude Code gets an id at launch; Codex and OpenCode find theirs", () => {
    const claude = planSession(findShipClass("claude-code"), () => "abc");
    expect(claude).toEqual({
      kind: "fixed",
      session: "abc",
      extraArgs: ["--session-id", "abc"],
    });
    expect(planSession(findShipClass("codex"))).toEqual({
      kind: "find",
      find: "codex-rollout",
    });
    expect(planSession(findShipClass("opencode"))).toEqual({
      kind: "find",
      find: "opencode-session",
    });
    expect(findShipClass("claude-code").resume?.resumeArgs("abc")).toEqual([
      "--resume",
      "abc",
    ]);
    expect(findShipClass("codex").resume?.resumeArgs("abc")).toEqual([
      "resume",
      "abc",
    ]);
  });

  test("a class without resume records nothing and says so", () => {
    for (const name of ["antigravity", "gemini", "perplexity"]) {
      const p = planSession(findShipClass(name));
      expect(p.kind).toBe("none");
      if (p.kind === "none") expect(p.say).toContain("not recorded");
    }
  });
});

function rollout(
  dir: string,
  id: string,
  cwd: string,
  mtimeMs: number,
  instructions = "",
) {
  mkdirSync(dir, { recursive: true });
  const f = join(dir, `rollout-2026-12-18T11-00-00-${id}.jsonl`);
  writeFileSync(
    f,
    `${JSON.stringify({ type: "session_meta", payload: { id, cwd, instructions } })}\n{"type":"x"}\n`,
  );
  utimesSync(f, mtimeMs / 1000, mtimeMs / 1000);
}

describe("Codex rollout finder", () => {
  test("finds the newest rollout of this folder since the launch", () => {
    const dir = join(base, "codex", "2026", "12", "18");
    const cwd = "/work/berth";
    rollout(dir, "old-id", cwd, 1_000);
    rollout(dir, "other-folder", "/work/elsewhere", 9_000);
    rollout(dir, "mine-1", cwd, 5_000);
    rollout(dir, "mine-2", cwd, 6_000);
    const sessionsDir = join(base, "codex");
    expect(findCodexRollout({ cwd, since: 4_000, sessionsDir })).toBe("mine-2");
    expect(findCodexRollout({ cwd, since: 7_000, sessionsDir })).toBeNull();
    expect(
      findCodexRollout({ cwd: "/nope", since: 0, sessionsDir }),
    ).toBeNull();
  });
});

describe("Codex rollout finder, long first line", () => {
  test("a session_meta line longer than one read (Codex 0.172 puts its instructions there) is found", () => {
    // On the Mac, 18 Dec 2026 (task P16.SS1.SH1.T4), the first line was 19,323 bytes and the
    // finder read 16,384, so no Codex dispatch recorded its session.
    const dir = join(base, "codex-long", "2026", "12", "18");
    rollout(dir, "long-id", "/work/long", 5_000, "x".repeat(200_000));
    const sessionsDir = join(base, "codex-long");
    expect(findCodexRollout({ cwd: "/work/long", since: 0, sessionsDir })).toBe(
      "long-id",
    );
  });
});

describe("OpenCode session finder", () => {
  const list = JSON.stringify([
    { id: "ses_old", directory: "C:\\w\\berth", created: 100 },
    { id: "ses_new", directory: "c:/w/berth/", created: 900 },
    { id: "ses_else", directory: "C:\\w\\other", created: 950 },
  ]);
  test("reads the id from `session list --format json`", () => {
    let argv: string[] = [];
    const run = (a: string[]) => {
      argv = a;
      return list;
    };
    expect(findOpencodeSession({ cwd: "C:\\w\\berth", since: 500, run })).toBe(
      "ses_new",
    );
    expect(argv).toEqual(["opencode", "session", "list", "--format", "json"]);
    expect(
      findOpencodeSession({ cwd: "C:\\w\\berth", since: 950, run }),
    ).toBeNull();
    expect(
      findOpencodeSession({ cwd: "C:\\w\\berth", since: 0, run: () => null }),
    ).toBeNull();
    expect(
      findOpencodeSession({ cwd: "C:\\w\\berth", since: 0, run: () => "x" }),
    ).toBeNull();
  });

  test("waitForSession gives up after the wait", async () => {
    let t = 0;
    const id = await waitForSession(
      "opencode-session",
      { cwd: "/none", since: 0, run: () => "[]" },
      {
        waitMs: 3000,
        sleep: async (ms) => {
          t += ms;
        },
        now: () => t,
      },
    );
    expect(id).toBeNull();
  });
});
