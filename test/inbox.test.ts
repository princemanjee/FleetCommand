import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { repoName } from "../src/fleet-home.ts";
import {
  ackInbox,
  type InboxCommandOptions,
  type InboxCore,
  InboxError,
  inboxPath,
  listInbox,
  runInboxCommand,
  sendInbox,
} from "../src/inbox.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";

// Each command asks git for the repository root, which is slow on a loaded machine.
setDefaultTimeout(60_000);

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-inbox-")));
// `inbox send` tells the task's running agent through herdr-core. These tests never reach the
// core in use: a session name no core runs under makes that step report it could not tell.
const HC_VARS = [
  "HC_SESSION",
  "HC_SOCKET",
  "HC_TERMINAL_SOCKET",
  "HC_TERMINAL_ID",
  "HC_SCOPE",
];
const savedHc = Object.fromEntries(HC_VARS.map((v) => [v, process.env[v]]));
for (const v of HC_VARS) delete process.env[v];
process.env.HC_SESSION = `fcinboxnone${process.pid}`;
// Put the variables back, so no later test file in the same run inherits the fake session.
afterAll(() => {
  for (const v of HC_VARS)
    if (savedHc[v] === undefined) delete process.env[v];
    else process.env[v] = savedHc[v];
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

const gitEnv: Record<string, string | undefined> = {
  ...process.env,
  GIT_CONFIG_COUNT: "0",
};

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: gitEnv });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

let n = 0;
/** A throwaway git repository, commissioned unless told otherwise. */
function sampleRepo(commissioned = true): string {
  const dir = join(base, `repo${n++}`);
  mkdirSync(dir);
  git(dir, "init", "-q");
  if (commissioned) commission(dir, { fleetHome: join(base, "fleet-home") });
  return dir;
}

interface Run {
  code: number;
  out: string[];
  err: string[];
}

async function fleetctl(root: string, ...args: string[]): Promise<Run> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(
    ["inbox", ...args, "--root", root],
    (l) => out.push(l),
    (l) => err.push(l),
  );
  return { code, out, err };
}

describe("steering inbox, core", () => {
  test("a sent message is a numbered file and appears in the list", async () => {
    const repo = sampleRepo();
    const r = await sendInbox(repo, "42", "steer left");
    expect(r.num).toBe(1);
    expect(r.file).toBe(
      join(repo, ".fleet", "ledger", "inbox", "42", "0001.msg"),
    );
    const text = readFileSync(r.file, "utf8");
    expect(text.startsWith("from: supervisor\nsent: ")).toBe(true);
    expect(text.endsWith("\n\nsteer left\n")).toBe(true);
    expect(listInbox(repo, "42")).toEqual([
      {
        num: 1,
        request: r.request,
        line: "steer left",
        file: r.file,
      },
    ]);
  });

  test("sends take the next number in order", async () => {
    const repo = sampleRepo();
    const a = await sendInbox(repo, "42", "one");
    const b = await sendInbox(repo, "42", "two");
    expect([a.num, b.num]).toEqual([1, 2]);
    expect(listInbox(repo, "42").map((m) => [m.num, m.line])).toEqual([
      [1, "one"],
      [2, "two"],
    ]);
  });

  test("ack moves the file to handled/, list loses it, a second ack is a no-op", async () => {
    const repo = sampleRepo();
    const sent = await sendInbox(repo, "42", "steer left");
    const handledFile = join(inboxPath(repo, "42"), "handled", "0001.msg");
    const first = await ackInbox(repo, "42", 1);
    expect(first).toEqual({ num: 1, moved: true, file: handledFile });
    expect(existsSync(sent.file)).toBe(false);
    expect(existsSync(handledFile)).toBe(true);
    expect(listInbox(repo, "42")).toEqual([]);
    const second = await ackInbox(repo, "42", 1);
    expect(second).toEqual({ num: 1, moved: false, file: handledFile });
    expect(existsSync(handledFile)).toBe(true);
    expect(listInbox(repo, "42")).toEqual([]);
  });

  test("ack of a number that is neither pending nor handled is an error", async () => {
    const repo = sampleRepo();
    await expect(ackInbox(repo, "42", 99)).rejects.toBeInstanceOf(InboxError);
    await expect(ackInbox(repo, "42", 0)).rejects.toBeInstanceOf(InboxError);
  });

  test("a number is never reused after a move to handled/", async () => {
    const repo = sampleRepo();
    await sendInbox(repo, "42", "one");
    await ackInbox(repo, "42", 1);
    const r = await sendInbox(repo, "42", "two");
    expect(r.num).toBe(2);
    expect(listInbox(repo, "42").map((m) => m.num)).toEqual([2]);
  });

  test("the message file round-trips: the body survives the move to handled/", async () => {
    const repo = sampleRepo();
    await sendInbox(repo, "42", "still here");
    const file = join(inboxPath(repo, "42"), "0001.msg");
    expect(listInbox(repo, "42")).toEqual([
      { num: 1, request: expect.any(String), line: "still here", file },
    ]);
    const r = await ackInbox(repo, "42", 1);
    expect(r.moved).toBe(true);
    // The handled copy keeps the header and the body.
    const handled = readFileSync(
      join(inboxPath(repo, "42"), "handled", "0001.msg"),
      "utf8",
    );
    expect(handled.startsWith("from: supervisor\nsent: ")).toBe(true);
    expect(handled.endsWith("\n\nstill here\n")).toBe(true);
  });

  test("bad task, line or commission state is refused and writes nothing", async () => {
    const repo = sampleRepo();
    const bad: [string, string][] = [
      ["", "x"],
      ["a b", "x"],
      ["42/slash", "x"],
      ["42", ""],
      ["42", "  "],
      ["42", "two\nlines"],
      ["42", "x".repeat(501)],
    ];
    for (const [task, line] of bad)
      await expect(sendInbox(repo, task, line)).rejects.toBeInstanceOf(
        InboxError,
      );
    expect(existsSync(inboxPath(repo, "42"))).toBe(false);

    const bare = sampleRepo(false);
    await expect(sendInbox(bare, "42", "x")).rejects.toBeInstanceOf(InboxError);
    expect(existsSync(join(bare, ".fleet"))).toBe(false);
  });
});

/** A stand-in core holding the given terminals; it records each call. */
function standInCore(
  terminals: { address: string; labels: Record<string, string> }[],
) {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  return {
    calls,
    core: async (): Promise<InboxCore> => ({
      client: {
        call: async (method: string, params: Record<string, unknown>) => {
          calls.push({ method, params });
          if (method === "terminal.list")
            return {
              terminals: terminals
                .filter((t) =>
                  Object.entries(
                    (params.labels ?? {}) as Record<string, string>,
                  ).every(([k, v]) => t.labels[k] === v),
                )
                .map((t) => ({
                  status: { state: "idle" },
                  ...t,
                  state: "running",
                })),
            };
          // What a real idle agent shows: its empty prompt.
          if (method === "terminal.read")
            return {
              text: "──────────────────────\n❯ \n──────────────────────",
            };
          if (method === "terminal.send") return { started: true };
          throw new Error(`unexpected ${method}`);
        },
      } as unknown as InboxCore["client"],
      close: () => {},
    }),
  };
}

async function send(
  repo: string,
  task: string,
  line: string,
  core: InboxCommandOptions["core"],
): Promise<Run> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runInboxCommand(["send", task, line, "--root", repo], {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    core,
  });
  return { code, out, err };
}

describe("messages reach the agent", () => {
  test("a message is typed into the running agent of that task in that repo", async () => {
    const repo = sampleRepo();
    const name = repoName(repo);
    const at = (spacedock: string, role: string) => ({
      "fleet.task": "42",
      "fleet.spacedock": spacedock,
      "fleet.role": role,
    });
    const c = standInCore([
      // A Fighter in the same berth carries the same task and repo: it is never told.
      { address: "t8", labels: at(name, "fighter") },
      { address: "t9", labels: at(name, "commander") },
      { address: "t3", labels: at("another-repo", "commander") },
    ]);
    const r = await send(repo, "42", "also add a second line", c.core);
    expect(r.code).toBe(0);
    expect(r.out).toEqual(["sent 0001; told the agent in t9"]);
    const sends = c.calls.filter((x) => x.method === "terminal.send");
    expect(sends).toHaveLength(1);
    expect(sends[0]?.params.terminal).toBe("t9");
    expect(sends[0]?.params.text).toBe(
      "Message 0001 from the supervisor: also add a second line (when it is handled, run: fleetctl inbox ack 42 1)",
    );
    // Saved first, so nothing is lost if the agent restarts.
    expect(listInbox(repo, "42").map((m) => m.line)).toEqual([
      "also add a second line",
    ]);
  });

  test("with no running agent for the task, it says the message waits in the inbox", async () => {
    const repo = sampleRepo();
    const c = standInCore([]);
    const r = await send(repo, "42", "steer left", c.core);
    expect(r.code).toBe(0);
    expect(r.out).toEqual([
      "sent 0001; no running agent for task 42 here, so it reads the message when it next checks its inbox",
    ]);
  });

  test("when Herdr cannot be reached, the message is still saved and it says why", async () => {
    const repo = sampleRepo();
    const r = await send(repo, "42", "steer left", async () => {
      throw new Error("no herdr-core is running here");
    });
    expect(r.code).toBe(0);
    expect(r.out).toEqual([
      "sent 0001; could not tell the agent (no herdr-core is running here), so it reads the message when it next checks its inbox",
    ]);
    expect(listInbox(repo, "42")).toHaveLength(1);
  });
});

describe("fleetctl inbox (command line)", () => {
  test("the check: send lists, ack removes, a second ack is a no-op", async () => {
    const repo = sampleRepo();
    let r = await fleetctl(repo, "send", "42", "steer left");
    expect(r.code).toBe(0);
    expect(r.out[0]).toStartWith("sent 0001; ");
    r = await fleetctl(repo, "send", "42", "steer right");
    expect(r.code).toBe(0);
    expect(r.out[0]).toStartWith("sent 0002; ");
    r = await fleetctl(repo, "list", "42");
    expect(r.code).toBe(0);
    expect(r.out).toEqual([
      "0001  not read yet, sent just now  steer left",
      "0002  not read yet, sent just now  steer right",
    ]);
    r = await fleetctl(repo, "ack", "42", "1");
    expect(r.code).toBe(0);
    expect(r.out).toEqual(["handled 0001"]);
    r = await fleetctl(repo, "list", "42");
    expect(r.code).toBe(0);
    expect(r.out).toEqual(["0002  not read yet, sent just now  steer right"]);
    r = await fleetctl(repo, "ack", "42", "1");
    expect(r.code).toBe(0);
    expect(r.out).toEqual(["already handled 0001"]);
    r = await fleetctl(repo, "list", "42");
    expect(r.code).toBe(0);
    expect(r.out).toEqual(["0002  not read yet, sent just now  steer right"]);
  });

  // A repository can track files under `.fleet/` (screenshots), so its berths are checked out
  // with a `.fleet/` folder that is not a silo.
  for (const tracked of [false, true])
    test(`a message sent to a task is listed and ackable from inside its berth${tracked ? ", when the repository tracks files under .fleet/" : ""}`, async () => {
      const repo = sampleRepo();
      const file = tracked ? join(".fleet", "shots", "a.txt") : "f.txt";
      mkdirSync(join(repo, ".fleet", "shots"), { recursive: true });
      writeFileSync(join(repo, file), "x");
      git(repo, "add", "-f", file);
      git(
        repo,
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@t",
        "commit",
        "-qm",
        "c",
      );
      const berth = join(repo, ".fleet", "spacedock", "cmd-42");
      git(repo, "worktree", "add", "-q", "-b", "fleet/cmd/42", berth);
      expect(existsSync(join(berth, ".fleet"))).toBe(tracked);
      let r = await fleetctl(repo, "send", "42", "steer left");
      expect(r.code).toBe(0);
      r = await fleetctl(berth, "list", "42");
      expect(r).toEqual({
        code: 0,
        out: ["0001  not read yet, sent just now  steer left"],
        err: [],
      });
      r = await fleetctl(berth, "ack", "42", "1");
      expect(r).toEqual({ code: 0, out: ["handled 0001"], err: [] });
      expect(
        existsSync(join(inboxPath(repo, "42"), "handled", "0001.msg")),
      ).toBe(true);
      expect(existsSync(join(berth, ".fleet", "ledger"))).toBe(false);
    });

  /** A commissioned repository with a linked worktree at `.fleet/spacedock/<name>`. */
  function repoWithCopy(name: string): { repo: string; copy: string } {
    const repo = sampleRepo();
    writeFileSync(join(repo, "f.txt"), "x");
    git(repo, "add", "f.txt");
    git(
      repo,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@t",
      "commit",
      "-qm",
      "c",
    );
    const copy = join(repo, ".fleet", "spacedock", name);
    git(repo, "worktree", "add", "-q", "-b", `fleet/${name}`, copy);
    return { repo, copy };
  }

  // Task P30.SS1.SH1.T41: a command that wrote the plan inside the copy left a ledger folder
  // there, and the inbox was then read from the copy, where no message ever arrives.
  test("a copy with a ledger folder of its own still uses the main repo's inbox", async () => {
    const { repo, copy } = repoWithCopy("cmd-42");
    mkdirSync(join(copy, ".fleet", "ledger", "inbox", "42"), {
      recursive: true,
    });
    for (const line of ["one", "two", "three"])
      expect((await fleetctl(repo, "send", "42", line)).code).toBe(0);
    expect((await fleetctl(copy, "list", "42")).out).toEqual([
      "0001  not read yet, sent just now  one",
      "0002  not read yet, sent just now  two",
      "0003  not read yet, sent just now  three",
    ]);
    expect(await fleetctl(copy, "ack", "42", "1")).toEqual({
      code: 0,
      out: ["handled 0001"],
      err: [],
    });
    expect(await fleetctl(copy, "cancel", "42", "2")).toEqual({
      code: 0,
      out: ["cancelled 0002"],
      err: [],
    });
    // A second acknowledge records nothing more, and one of a cancelled message leaves it cancelled.
    expect((await fleetctl(copy, "ack", "42", "1")).code).toBe(0);
    expect((await fleetctl(copy, "ack", "42", "2")).code).toBe(0);
    expect((await fleetctl(repo, "list", "42", "--all")).out).toEqual([
      "0001  read just now, handled  one",
      "0002  cancelled just now  two",
      "0003  not read yet, sent just now  three",
    ]);
    const done = readLedger(ledgerPath(repo)).records.filter(
      (x) => x.kind === "inbox.completed",
    );
    expect(done.map((x) => [x.data?.num, x.data?.by])).toEqual([[1, "ack"]]);
  });

  test("with no task named, list, ack and cancel in a copy use the copy's own task", async () => {
    const { repo, copy } = repoWithCopy("cmd-P1.SS1.SH1.T2");
    for (const line of ["one", "two"])
      expect((await fleetctl(repo, "send", "P1.SS1.SH1.T2", line)).code).toBe(
        0,
      );
    await fleetctl(repo, "send", "other", "not mine");
    expect((await fleetctl(copy, "list")).out).toEqual([
      "0001  not read yet, sent just now  one",
      "0002  not read yet, sent just now  two",
    ]);
    expect((await fleetctl(copy, "ack", "1")).out).toEqual(["handled 0001"]);
    expect((await fleetctl(copy, "cancel", "2")).out).toEqual([
      "cancelled 0002",
    ]);
    expect((await fleetctl(copy, "list")).out).toEqual(["no messages"]);
    // A task with its number forgotten is not taken for a number.
    const r = await fleetctl(copy, "ack", "P1.SS1.SH1.T2");
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain("Usage: fleetctl inbox ack");
  });

  test("with no task named outside a task's copy, the command says to name one", async () => {
    const { repo, copy } = repoWithCopy("proof-1");
    for (const dir of [repo, copy])
      for (const args of [["list"], ["ack", "1"], ["cancel", "1"]]) {
        const r = await fleetctl(dir, ...args);
        expect(r.code).toBe(1);
        expect(r.err.join("\n")).toContain("name the task");
      }
  });

  test("a commissioned worktree of a repository with no ledger keeps its own inbox", async () => {
    const { repo, copy } = repoWithCopy("cmd-42");
    rmSync(join(repo, ".fleet", "ledger"), { recursive: true, force: true });
    mkdirSync(join(copy, ".fleet", "ledger"), { recursive: true });
    expect((await fleetctl(copy, "send", "42", "here")).code).toBe(0);
    expect(existsSync(join(inboxPath(copy, "42"), "0001.msg"))).toBe(true);
    expect((await fleetctl(copy, "list", "42")).out).toEqual([
      "0001  not read yet, sent just now  here",
    ]);
  });

  test("an empty inbox lists no messages", async () => {
    const repo = sampleRepo();
    const r = await fleetctl(repo, "list", "7");
    expect(r.code).toBe(0);
    expect(r.out).toEqual(["no messages"]);
  });

  test("an unknown number exits non-zero and names the number", async () => {
    const repo = sampleRepo();
    const r = await fleetctl(repo, "ack", "42", "99");
    expect(r.code).toBe(1);
    expect(r.err[0]).toContain("no message 0099");
  });

  test("a bad task, line or number exits non-zero", async () => {
    const repo = sampleRepo();
    expect((await fleetctl(repo, "send", "a b", "x")).code).not.toBe(0);
    expect((await fleetctl(repo, "send", "42", "")).code).not.toBe(0);
    expect((await fleetctl(repo, "send", "42", "two\nlines")).code).not.toBe(0);
    expect((await fleetctl(repo, "ack", "42", "x")).code).not.toBe(0);
    expect((await fleetctl(repo, "ack", "42", "0")).code).not.toBe(0);
  });

  test("a non-commissioned repository exits non-zero", async () => {
    const bare = sampleRepo(false);
    const r = await fleetctl(bare, "send", "42", "x");
    expect(r.code).toBe(1);
    expect(r.err[0]).toContain("not commissioned");
  });

  test("outside a git repository exits non-zero", async () => {
    const dir = join(base, `plain${n++}`);
    mkdirSync(dir);
    const r = await fleetctl(dir, "list", "42");
    expect(r.code).toBe(1);
    expect(r.err[0]).toContain("not inside a git repository");
  });

  test("a wrong verb or argument count exits non-zero with the usage", async () => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await main(
      ["inbox"],
      (l) => out.push(l),
      (l) => err.push(l),
    );
    expect(code).toBe(1);
    expect(out).toEqual([]);
    expect(err).toHaveLength(6);
    expect(await main(["inbox", "nudge", "42"])).toBe(1);
    expect(await main(["inbox", "send", "42"])).toBe(1);
    expect(await main(["inbox", "send", "42", "x", "y"])).toBe(1);
    // In a project of its own: run from an agent's isolated copy, this acknowledged that agent's real message.
    expect(await main(["inbox", "ack", "42", "--root", sampleRepo()])).toBe(1);
  });
});

describe("concurrency across processes", () => {
  test("6 separate processes x 20 sends give 120 messages with distinct numbers", async () => {
    const repo = sampleRepo();
    const goFile = join(base, "go-inbox");
    const writer = join(import.meta.dir, "inbox-writer.ts");
    const procs = Array.from({ length: 6 }, (_, w) =>
      spawn(process.execPath, [writer, repo, "42", String(w), "20", goFile], {
        stdio: "inherit",
      }),
    );
    writeFileSync(goFile, "go");
    const codes = await Promise.all(
      procs.map(
        (p) => new Promise<number | null>((res) => p.on("exit", (c) => res(c))),
      ),
    );
    expect(codes).toEqual([0, 0, 0, 0, 0, 0]);
    const msgs = listInbox(repo, "42");
    expect(msgs.map((m) => m.num)).toEqual(
      Array.from({ length: 120 }, (_, i) => i + 1),
    );
    expect(existsSync(join(inboxPath(repo, "42"), "0000.msg.lock"))).toBe(
      false,
    );
  }, 120_000);
});
