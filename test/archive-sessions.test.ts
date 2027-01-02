// Step 5 (part 2) of `fleetctl project deregister` (spec part 4.7, ticket 39):
// Each agent's conversation is archived from every machine, secrets replaced, without tool output;
// a machine that is off is named "not read: off" and read by `go-on` when it is back.
// Two throwaway fleet homes and throwaway repositories stand for two machines; a stand-in core on
// its own socket carries the second machine's commands and file reads.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { defaultFleetSettings, writeFleetSettings } from "../src/fleet-home.ts";
import { PROTOCOL_GENERATION } from "../src/herdr/types.ts";
import { encodeProjectPath } from "../src/past-chats.ts";
import { archiveChats } from "../src/project-archive.ts";
import { runProjectDeregister } from "../src/project-deregister.ts";
import type { ProjectRun } from "../src/project-runs.ts";
import { redactSecrets } from "../src/secrets-check.ts";

// Made up, built here so no key-shaped text stands in the file.
const KEY = `sk-${"Ab8Cd3Ef6Gh9".repeat(3)}`;
const REMOVED = "[secret removed]";

const KEYS = [
  "FLEET_HOME",
  "CLAUDE_CONFIG_DIR",
  "HC_SOCKET",
  "FLEETCTL_NO_PAST_CHATS",
] as const;

let before: Partial<Record<(typeof KEYS)[number], string | undefined>>;
let base: string;
let oneHome: string;
let twoHome: string;
let oneClaude: string;
let twoClaude: string;
let oneRepo: string;
let twoRepo: string;
let archive: string;
let server: net.Server;
let twoState: "connected" | "unreachable";
let failTwoExec = false;

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args],
    { cwd, encoding: "utf8" },
  );
  expect(`${r.status} ${r.stderr}`).toStartWith("0 ");
  return r.stdout.trim();
}

/** Run fleetctl against one throwaway home. */
async function fleetctl(home: string, ...args: string[]) {
  const had = process.env.FLEET_HOME;
  process.env.FLEET_HOME = home;
  const out: string[] = [];
  const err: string[] = [];
  try {
    const code = await main(
      args,
      (l) => out.push(l),
      (l) => err.push(l),
    );
    return { code, out: out.join("\n"), err: err.join("\n") };
  } finally {
    process.env.FLEET_HOME = had;
  }
}

/** Write a Claude Code JSONL transcript under `<claudeDir>/projects/<encoded(cwd)>/<session>.jsonl`. */
function writeTranscript(
  claudeDir: string,
  cwd: string,
  sessionId: string,
  records: object[],
): string {
  const dir = join(claudeDir, "projects", encodeProjectPath(cwd));
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${sessionId}.jsonl`);
  writeFileSync(
    file,
    `${records.map((r) => JSON.stringify({ sessionId, cwd, ...r })).join("\n")}\n`,
  );
  return file;
}

/** Run a command on the stand-in second machine (using twoHome and twoClaude). */
async function runOnTwo(argv: string[]) {
  if (failTwoExec)
    return { code: 1, stdout: "", stderr: "machine two unreachable" };
  if (argv[1] === "--version")
    return { code: 0, stdout: "0.1.0 (test)\n", stderr: "" };
  if (argv[0] === "fleetctl" || argv[0]?.endsWith("fleetctl")) {
    const r = await fleetctl(twoHome, ...argv.slice(1));
    return { code: r.code, stdout: r.out, stderr: r.err };
  }
  const r = spawnSync(argv[0] as string, argv.slice(1), {
    encoding: "utf8",
    windowsHide: true,
    env: { ...process.env, FLEET_HOME: twoHome, CLAUDE_CONFIG_DIR: twoClaude },
  });
  return {
    code: r.status ?? 1,
    stdout: r.stdout ?? "",
    stderr: r.stderr ?? "",
  };
}

/** Read a text file for `file.read` RPC on the stand-in second machine. */
function readFileOnTwo(p: Record<string, unknown>) {
  const path = String(p.path ?? "");
  const raw = readFileSync(path, "utf8");
  const all = raw.split(/(?<=\n)/);
  const lines = raw === "" ? 0 : all.length;
  const first = typeof p.offset === "number" && p.offset >= 1 ? p.offset : 1;
  const limit = typeof p.limit === "number" && p.limit > 0 ? p.limit : lines;
  const slice = all.slice(first - 1, first - 1 + limit);
  const last = slice.length > 0 ? first + slice.length - 1 : first - 1;
  return { first, last, lines, text: slice.join("") };
}

async function coreAnswer(
  method: string,
  p: Record<string, unknown>,
): Promise<unknown> {
  const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");
  if (method === "server.status") return { core: { id: "one", name: "one" } };
  if (method === "terminal.list") return { terminals: [] };
  if (method === "machine.list")
    return {
      machines: [
        {
          id: "two",
          name: "two",
          host: "two",
          target: "me@two",
          state: twoState,
          version: "0.1.0",
        },
      ],
    };
  if (method === "machine.exec")
    return runOnTwo(p.argv as string[]).then((r) => ({
      code: r.code,
      stdout: b64(r.stdout),
      stderr: b64(r.stderr),
      ms: 1,
      timed_out: false,
      truncated: false,
    }));
  if (method === "file.read") return readFileOnTwo(p);
  return { generation: PROTOCOL_GENERATION };
}

const makeRun = (): ProjectRun => ({
  id: "deregister-20270102030405-abcdef",
  workflow: "deregister",
  project: "demo",
  projectPath: oneRepo,
  askedBy: "owner",
  createdAt: "2027-01-02T03:04:05.000Z",
  input: {},
  steps: [],
});

beforeEach(async () => {
  before = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  base = realpathSync(mkdtempSync(join(tmpdir(), "archive-sess-")));
  oneHome = join(base, "one-home");
  twoHome = join(base, "two-home");
  oneClaude = join(base, "one-claude");
  twoClaude = join(base, "two-claude");
  oneRepo = join(base, "one", "demo");
  twoRepo = join(base, "two", "demo");

  mkdirSync(oneHome, { recursive: true });
  mkdirSync(twoHome, { recursive: true });
  mkdirSync(oneRepo, { recursive: true });
  mkdirSync(twoRepo, { recursive: true });

  writeFleetSettings(oneHome, { ...defaultFleetSettings(), fleet_name: "one" });
  writeFleetSettings(twoHome, { ...defaultFleetSettings(), fleet_name: "two" });

  git(oneRepo, "init", "-q", "-b", "main");
  writeFileSync(join(oneRepo, "README.md"), "# demo\n");
  git(oneRepo, "add", "README.md");
  git(oneRepo, "commit", "-q", "-m", "init");
  commission(oneRepo, { fleetHome: oneHome });

  git(twoRepo, "init", "-q", "-b", "main");
  writeFileSync(join(twoRepo, "README.md"), "# demo\n");
  git(twoRepo, "add", "README.md");
  git(twoRepo, "commit", "-q", "-m", "init");
  commission(twoRepo, { fleetHome: twoHome });

  process.env.FLEET_HOME = oneHome;
  process.env.CLAUDE_CONFIG_DIR = oneClaude;
  delete process.env.FLEETCTL_NO_PAST_CHATS;
  archive = join(oneRepo, ".fleet-archive", "2027-01-02");
  twoState = "connected";
  failTwoExec = false;

  const socket =
    process.platform === "win32"
      ? `\\\\.\\pipe\\archsess-${process.pid}-${Date.now()}`
      : join("/tmp", `archsess-${process.pid}-${Date.now()}.sock`);
  server = net.createServer((s) => {
    s.on("error", () => {});
    let had = "";
    s.on("data", (d) => {
      had += d;
      const lines = had.split("\n");
      had = lines.pop() as string;
      for (const l of lines) {
        const { id, method, params } = JSON.parse(l);
        Promise.resolve()
          .then(() => coreAnswer(method, params ?? {}))
          .then(
            (result) =>
              s.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`),
            (err) =>
              s.write(
                `${JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32000, message: String(err), data: { kind: "io" } } })}\n`,
              ),
          );
      }
    });
  });
  await new Promise<void>((ready) => server.listen(socket, ready));
  process.env.HC_SOCKET = socket;
});

afterEach(async () => {
  await new Promise((done) => server.close(done));
  for (const k of KEYS) {
    const v = before[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(base, { recursive: true, force: true, maxRetries: 10 });
});

describe("archiving agent conversations from every machine", () => {
  test("two throwaway homes each holding one conversation: archive holds both under its machine and its Mission", async () => {
    const oneBerth = join(oneRepo, ".fleet", "spacedock", "cmd-P1.SS1.SH1.T1");
    const twoBerth = join(twoRepo, ".fleet", "spacedock", "cmd-P1.SS1.SH1.T2");
    const oneFile = writeTranscript(oneClaude, oneBerth, "sess-one-1", [
      {
        type: "user",
        timestamp: "2027-01-02T01:00:00.000Z",
        message: { content: "Build the login route on machine one." },
      },
      {
        type: "assistant",
        timestamp: "2027-01-02T01:01:00.000Z",
        message: {
          content: [{ type: "text", text: "Done on machine one." }],
        },
      },
    ]);
    const twoFile = writeTranscript(twoClaude, twoBerth, "sess-two-2", [
      {
        type: "user",
        timestamp: "2027-01-02T02:00:00.000Z",
        message: { content: "Build the billing route on machine two." },
      },
      {
        type: "assistant",
        timestamp: "2027-01-02T02:01:00.000Z",
        message: {
          content: [{ type: "text", text: "Done on machine two." }],
        },
      },
    ]);
    const oneBefore = readFileSync(oneFile);
    const twoBefore = readFileSync(twoFile);

    await archiveChats(makeRun());

    const oneOut = join(
      archive,
      "sessions",
      "one",
      "P1.SS1.SH1.T1",
      "sess-one-1.jsonl",
    );
    const twoOut = join(
      archive,
      "sessions",
      "two",
      "P1.SS1.SH1.T2",
      "sess-two-2.jsonl",
    );
    expect(existsSync(oneOut)).toBe(true);
    expect(existsSync(twoOut)).toBe(true);

    const oneLines = readFileSync(oneOut, "utf8")
      .trimEnd()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(oneLines).toEqual([
      {
        role: "user",
        ts: "2027-01-02T01:00:00.000Z",
        text: "Build the login route on machine one.",
      },
      {
        role: "assistant",
        ts: "2027-01-02T01:01:00.000Z",
        text: "Done on machine one.",
      },
    ]);

    const twoLines = readFileSync(twoOut, "utf8")
      .trimEnd()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(twoLines).toEqual([
      {
        role: "user",
        ts: "2027-01-02T02:00:00.000Z",
        text: "Build the billing route on machine two.",
      },
      {
        role: "assistant",
        ts: "2027-01-02T02:01:00.000Z",
        text: "Done on machine two.",
      },
    ]);

    const machinesMd = readFileSync(
      join(archive, "sessions", "machines.md"),
      "utf8",
    );
    expect(machinesMd).toContain("one");
    expect(machinesMd).toContain("two");
    expect(machinesMd).not.toContain("not read: off");

    // Originals are never touched.
    expect(readFileSync(oneFile)).toEqual(oneBefore);
    expect(readFileSync(twoFile)).toEqual(twoBefore);
  });

  test("tool output in a conversation is not in the archive; owner and agent words are, secrets replaced", async () => {
    const berth = join(oneRepo, ".fleet", "spacedock", "cmd-P1.SS1.SH1.T3");
    writeTranscript(oneClaude, berth, "sess-tools", [
      {
        type: "summary",
        summary: "BOOKKEEPING_SUMMARY_NOT_IN_ARCHIVE",
      },
      {
        type: "user",
        timestamp: "2027-01-02T01:00:00.000Z",
        message: { content: `Owner asks: inspect auth using ${KEY}` },
      },
      {
        type: "assistant",
        timestamp: "2027-01-02T01:00:10.000Z",
        message: {
          content: [
            { type: "text", text: "Agent replies: checking auth now." },
            {
              type: "tool_use",
              id: "tu_1",
              name: "Read",
              input: { file_path: "/etc/secret", note: "TOOL_CALL_INPUT_XYZ" },
            },
          ],
        },
      },
      {
        type: "user",
        timestamp: "2027-01-02T01:00:15.000Z",
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: "tu_1",
              content: "TOOL_OUTPUT_SECRET_BLOB_12345",
            },
          ],
        },
      },
      {
        type: "user",
        timestamp: "2027-01-02T01:00:20.000Z",
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: "tu_2",
              content: "MIXED_TOOL_OUTPUT_99999",
            },
            {
              type: "text",
              text: "Owner follow-up: rotate DB_PASSWORD=made-up-secret-value-99",
            },
          ],
        },
      },
      {
        type: "assistant",
        timestamp: "2027-01-02T01:00:30.000Z",
        message: {
          content: [
            { type: "thinking", thinking: "INTERNAL_THINKING_NOT_ARCHIVED" },
            { type: "text", text: "Agent replies: rotated and verified." },
          ],
        },
      },
    ]);

    await archiveChats(makeRun());

    const out = join(
      archive,
      "sessions",
      "one",
      "P1.SS1.SH1.T3",
      "sess-tools.jsonl",
    );
    expect(existsSync(out)).toBe(true);
    const raw = readFileSync(out, "utf8");
    const lines = raw
      .trimEnd()
      .split("\n")
      .map((l) => JSON.parse(l));

    expect(lines).toEqual([
      {
        role: "user",
        ts: "2027-01-02T01:00:00.000Z",
        text: `Owner asks: inspect auth using ${REMOVED}`,
      },
      {
        role: "assistant",
        ts: "2027-01-02T01:00:10.000Z",
        text: "Agent replies: checking auth now.",
      },
      {
        role: "user",
        ts: "2027-01-02T01:00:20.000Z",
        text: `Owner follow-up: rotate ${REMOVED}`,
      },
      {
        role: "assistant",
        ts: "2027-01-02T01:00:30.000Z",
        text: "Agent replies: rotated and verified.",
      },
    ]);

    expect(raw).not.toContain("TOOL_CALL_INPUT_XYZ");
    expect(raw).not.toContain("TOOL_OUTPUT_SECRET_BLOB_12345");
    expect(raw).not.toContain("MIXED_TOOL_OUTPUT_99999");
    expect(raw).not.toContain("BOOKKEEPING_SUMMARY_NOT_IN_ARCHIVE");
    expect(raw).not.toContain("INTERNAL_THINKING_NOT_ARCHIVED");
    expect(raw).not.toContain(KEY);
    expect(raw).not.toContain("made-up-secret-value-99");
  });

  test("redactSecrets and archived conversations replace quoted, longer-named and short (<8 char) secrets", async () => {
    const cases = [
      { input: '{"password": "made-up-value-1"}', secret: "made-up-value-1" },
      { input: "DB_PASSWORD=made-up-value-2", secret: "made-up-value-2" },
      {
        input: '{\\"client_secret\\":\\"made-up-value-3\\"}',
        secret: "made-up-value-3",
      },
      {
        input: "AWS_SECRET_ACCESS_KEY='made-up-value-4'",
        secret: "made-up-value-4",
      },
      { input: "password=abc1", secret: "abc1" },
      { input: "token: xyz", secret: "xyz" },
      { input: '{"password": "pw12"}', secret: "pw12" },
      { input: "DB_PASSWORD=1234", secret: "1234" },
      { input: "api_key=k9", secret: "k9" },
    ];
    for (const c of cases) {
      const cleaned = redactSecrets(c.input);
      expect(cleaned).not.toContain(c.secret);
      expect(cleaned).toContain(REMOVED);
    }

    const berth = join(oneRepo, ".fleet", "spacedock", "cmd-P1.SS1.SH1.T4");
    writeTranscript(
      oneClaude,
      berth,
      "sess-short-secrets",
      cases.map((c) => ({
        type: "user",
        message: { content: `value: ${c.input}` },
      })),
    );

    await archiveChats(makeRun());

    const raw = readFileSync(
      join(
        archive,
        "sessions",
        "one",
        "P1.SS1.SH1.T4",
        "sess-short-secrets.jsonl",
      ),
      "utf8",
    );
    for (const c of cases) {
      expect(raw).not.toContain(c.secret);
    }
  });

  test("First Mate's words about other projects in the shared fleet home are not archived", async () => {
    const oneSharedFm = join(oneHome, "first-mate");
    const twoSharedFm = join(twoHome, "first-mate");
    writeTranscript(oneClaude, oneSharedFm, "fm-shared-one", [
      {
        type: "user",
        message: { content: "How is other-app going?" },
      },
      {
        type: "assistant",
        message: { content: "other-app has PRIVATE_OTHER_PROJECT_PLANS." },
      },
      {
        type: "user",
        message: { content: "What is the status of demo?" },
      },
      {
        type: "assistant",
        message: { content: "demo is ready to archive." },
      },
    ]);
    writeTranscript(twoClaude, twoSharedFm, "fm-shared-two", [
      {
        type: "user",
        message: {
          content: "Check other-app: SECOND_MACHINE_OTHER_PROJECT_WORDS.",
        },
      },
    ]);

    await archiveChats(makeRun());

    const fmOut = join(
      archive,
      "sessions",
      "one",
      "first-mate",
      "fm-shared-one.jsonl",
    );
    expect(existsSync(fmOut)).toBe(true);
    const fmRaw = readFileSync(fmOut, "utf8");
    expect(fmRaw).toContain("What is the status of demo?");
    expect(fmRaw).toContain("demo is ready to archive.");
    expect(fmRaw).not.toContain("PRIVATE_OTHER_PROJECT_PLANS");
    expect(fmRaw).not.toContain("other-app");

    const allFiles = readdirSync(join(archive, "sessions"), {
      recursive: true,
    }) as string[];
    const allText = allFiles
      .map((f) => {
        try {
          return readFileSync(join(archive, "sessions", f), "utf8");
        } catch {
          return "";
        }
      })
      .join("\n");
    expect(allText).not.toContain("PRIVATE_OTHER_PROJECT_PLANS");
    expect(allText).not.toContain("SECOND_MACHINE_OTHER_PROJECT_WORDS");
    expect(
      readFileSync(join(archive, "sessions", "machines.md"), "utf8"),
    ).toContain("left out");
  });

  test("plan ids in the shared First Mate chat do not match another project's turns", async () => {
    // Write a plan for `demo` containing P1.SS1.SH1.T1 — every project uses the same id scheme.
    mkdirSync(join(oneRepo, ".fleet", "ledger"), { recursive: true });
    writeFileSync(
      join(oneRepo, ".fleet", "ledger", "plan.json"),
      JSON.stringify({
        schema_version: 2,
        items: [
          {
            id: "P1.SS1.SH1.T1",
            level: "task",
            title: "Demo task",
            status: "done",
          },
        ],
      }),
    );

    const oneSharedFm = join(oneHome, "first-mate");
    writeTranscript(oneClaude, oneSharedFm, "fm-plan-id", [
      {
        type: "user",
        message: { content: "How is other-app P1.SS1.SH1.T1 going?" },
      },
      {
        type: "assistant",
        message: {
          content: "P1.SS1.SH1.T1 finished with OTHER_APP_PLAN_SECRET.",
        },
      },
      {
        type: "user",
        message: { content: "Check demo status." },
      },
    ]);

    await archiveChats(makeRun());

    const fmOut = join(
      archive,
      "sessions",
      "one",
      "first-mate",
      "fm-plan-id.jsonl",
    );
    expect(existsSync(fmOut)).toBe(true);
    const fmRaw = readFileSync(fmOut, "utf8");
    expect(fmRaw).toContain("Check demo status.");
    expect(fmRaw).not.toContain("OTHER_APP_PLAN_SECRET");
    expect(fmRaw).not.toContain("other-app");
    expect(
      readFileSync(join(archive, "sessions", "machines.md"), "utf8"),
    ).toContain("2 fleet-home turns left out");
  });

  test("when herdr-core cannot be reached, machines.md says other machines were not read", async () => {
    const oneBerth = join(oneRepo, ".fleet", "spacedock", "cmd-P1.SS1.SH1.T1");
    writeTranscript(oneClaude, oneBerth, "sess-no-core", [
      { type: "user", message: { content: "Local words without core." } },
    ]);

    const prevSocket = process.env.HC_SOCKET;
    delete process.env.HC_SOCKET;
    try {
      await archiveChats(makeRun());
    } finally {
      if (prevSocket !== undefined) process.env.HC_SOCKET = prevSocket;
    }

    expect(
      existsSync(
        join(archive, "sessions", "one", "P1.SS1.SH1.T1", "sess-no-core.jsonl"),
      ),
    ).toBe(true);
    const machinesMd = readFileSync(
      join(archive, "sessions", "machines.md"),
      "utf8",
    );
    expect(machinesMd).toContain("other machines: not read");
  });

  test("First Mate, Commander and Fighter conversations are archived; another project's are not", async () => {
    const firstMate = join(oneRepo, ".fleet", "home", "first-mate");
    const commander = join(oneRepo, ".fleet", "spacedock", "cmd-P2.SS1.SH1.T1");
    const fighter = join(
      oneRepo,
      ".fleet",
      "spacedock",
      "ftr-P2.SS1.SH1.T1.TG1",
    );
    const otherProject = join(base, "unrelated-project");

    writeTranscript(oneClaude, firstMate, "fm-1", [
      { type: "user", message: { content: "First Mate status check." } },
    ]);
    writeTranscript(oneClaude, commander, "cmd-1", [
      { type: "assistant", message: { content: "Commander reporting." } },
    ]);
    writeTranscript(oneClaude, fighter, "ftr-1", [
      { type: "assistant", message: { content: "Fighter target complete." } },
    ]);
    writeTranscript(oneClaude, otherProject, "other-1", [
      { type: "user", message: { content: "UNRELATED_PROJECT_WORDS" } },
    ]);

    await archiveChats(makeRun());

    expect(
      readFileSync(
        join(archive, "sessions", "one", "first-mate", "fm-1.jsonl"),
        "utf8",
      ),
    ).toContain("First Mate status check.");
    expect(
      readFileSync(
        join(archive, "sessions", "one", "P2.SS1.SH1.T1", "cmd-1.jsonl"),
        "utf8",
      ),
    ).toContain("Commander reporting.");
    expect(
      readFileSync(
        join(archive, "sessions", "one", "P2.SS1.SH1.T1.TG1", "ftr-1.jsonl"),
        "utf8",
      ),
    ).toContain("Fighter target complete.");

    const allFiles = readdirSync(join(archive, "sessions"), {
      recursive: true,
    }) as string[];
    const allText = allFiles
      .map((f) => {
        try {
          return readFileSync(join(archive, "sessions", f), "utf8");
        } catch {
          return "";
        }
      })
      .join("\n");
    expect(allText).not.toContain("UNRELATED_PROJECT_WORDS");
  });

  test("with the second home not answering: archive says 'not read: off', the run goes on, and go-on reads it when it is back", async () => {
    const oneBerth = join(oneRepo, ".fleet", "spacedock", "cmd-P1.SS1.SH1.T1");
    const twoBerth = join(twoRepo, ".fleet", "spacedock", "cmd-P1.SS1.SH1.T2");
    writeTranscript(oneClaude, oneBerth, "sess-one", [
      { type: "user", message: { content: "Work from machine one." } },
    ]);
    writeTranscript(twoClaude, twoBerth, "sess-two", [
      { type: "user", message: { content: "Work from machine two." } },
    ]);

    twoState = "unreachable";

    // Start a real deregister run and advance it to step 5 ("Archiving the chats").
    const startCode = await runProjectDeregister(
      ["demo", "--confirm", "demo"],
      { out: () => {}, err: () => {} },
      { carry: async () => "t1" },
    );
    expect(startCode).toBe(0);

    const listed = await fleetctl(oneHome, "project", "runs", "--json");
    const runRec = JSON.parse(listed.out).runs[0] as ProjectRun;
    const runFile = join(oneHome, "project-runs", `${runRec.id}.json`);
    const date = runRec.createdAt.slice(0, 10);
    const runArchive = join(oneRepo, ".fleet-archive", date);

    // Run `go-on` with nothing set by hand: every step runs in order and the run goes on past step 5.
    const first = await fleetctl(oneHome, "project", "go-on", runRec.id);
    expect(first.code).toBe(0);

    const afterFirst = JSON.parse(readFileSync(runFile, "utf8")) as ProjectRun;
    const archiveStep = afterFirst.steps.find(
      (s) => s.name === "Archiving the chats",
    );
    const lastStep = afterFirst.steps.at(-1);
    expect(archiveStep?.state).toBe("done");
    expect(archiveStep?.result).toContain("not read: off");
    expect(lastStep?.state).toBe("done");

    expect(
      existsSync(
        join(runArchive, "sessions", "one", "P1.SS1.SH1.T1", "sess-one.jsonl"),
      ),
    ).toBe(true);
    expect(
      existsSync(
        join(runArchive, "sessions", "two", "P1.SS1.SH1.T2", "sess-two.jsonl"),
      ),
    ).toBe(false);
    expect(
      readFileSync(join(runArchive, "sessions", "machines.md"), "utf8"),
    ).toContain("- two: not read: off");

    // Machine two comes back: plain `go-on` (no hand edits) reads its conversation and clears "not read: off".
    twoState = "connected";
    const second = await fleetctl(oneHome, "project", "go-on", runRec.id);
    expect(second.code).toBe(0);

    const twoOut = join(
      runArchive,
      "sessions",
      "two",
      "P1.SS1.SH1.T2",
      "sess-two.jsonl",
    );
    expect(existsSync(twoOut)).toBe(true);
    expect(readFileSync(twoOut, "utf8")).toContain("Work from machine two.");
    expect(
      existsSync(
        join(runArchive, "sessions", "one", "P1.SS1.SH1.T1", "sess-one.jsonl"),
      ),
    ).toBe(true);
    const machinesAfter = readFileSync(
      join(runArchive, "sessions", "machines.md"),
      "utf8",
    );
    expect(machinesAfter).not.toContain("not read: off");
    expect(machinesAfter).toContain("- two: 1 conversation archived");
  });

  test("a failed read on a connected peer fails honestly instead of calling it 'not read: off', and re-running is idempotent", async () => {
    const oneBerth = join(oneRepo, ".fleet", "spacedock", "cmd-P1.SS1.SH1.T1");
    const twoBerth = join(twoRepo, ".fleet", "spacedock", "cmd-P1.SS1.SH1.T2");
    writeTranscript(oneClaude, oneBerth, "sess-1", [
      { type: "user", message: { content: "Local words." } },
    ]);
    writeTranscript(twoClaude, twoBerth, "sess-2", [
      { type: "user", message: { content: "Remote words." } },
    ]);

    failTwoExec = true;
    await expect(archiveChats(makeRun())).rejects.toThrow(/two/i);
    if (existsSync(join(archive, "sessions", "machines.md"))) {
      expect(
        readFileSync(join(archive, "sessions", "machines.md"), "utf8"),
      ).not.toContain("not read: off");
    }

    failTwoExec = false;
    await archiveChats(makeRun());
    await archiveChats(makeRun());

    const twoOut = join(
      archive,
      "sessions",
      "two",
      "P1.SS1.SH1.T2",
      "sess-2.jsonl",
    );
    expect(readFileSync(twoOut, "utf8").trimEnd().split("\n")).toHaveLength(1);
    expect(
      readFileSync(join(archive, "sessions", "machines.md"), "utf8"),
    ).not.toContain("not read: off");
  });
});
