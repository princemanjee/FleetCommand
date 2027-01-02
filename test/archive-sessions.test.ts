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
import {
  defaultFleetSettings,
  writeFleetSettings,
} from "../src/fleet-home.ts";
import { PROTOCOL_GENERATION } from "../src/herdr/types.ts";
import { encodeProjectPath } from "../src/past-chats.ts";
import { archiveChats } from "../src/project-archive.ts";
import type { ProjectRun } from "../src/project-runs.ts";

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

function coreAnswer(method: string, p: Record<string, unknown>) {
  const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");
  if (method === "server.status") return { core: { id: "one", name: "one" } };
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
});
