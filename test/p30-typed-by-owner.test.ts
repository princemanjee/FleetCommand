// Task P30.SS2.SH1.T19: only words a person typed are kept as the owner's. On 29 Dec 2026 a timer the Orchestrator set
// for itself typed its prompt in its terminal and it was kept as the owner's words. The hook input of a scheduled prompt
// has the same fields as a typed one (read from Claude Code 2.1.358); the session's transcript holds the call that set
// the timer before it fires, and at the stop it marks who wrote each prompt. All words here are made up.
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runAgentHook } from "../src/agent-hook.ts";
import { commission } from "../src/commission.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import { inputsHere, readFirst } from "../src/owner-inputs.ts";

let tmp = "";
let repo = "";
let home = "";
let n = 0;
const saved = { ...process.env };
const KEYS = [
  "FLEET_HOME",
  "HERDR_APP_HOME",
  "FLEET_OWNER_INPUTS_COPY_DIR",
] as const;
beforeAll(async () => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "fc-typed-by-owner-")));
  process.env.HERDR_APP_HOME = join(tmp, "herdr");
  process.env.FLEET_OWNER_INPUTS_COPY_DIR = join(tmp, "copy");
  repo = join(tmp, "FleetCommand");
  spawnSync("git", ["init", "-q", repo]);
  process.env.FLEET_HOME = join(tmp, "home-0");
  await commission(repo);
});
beforeEach(async () => {
  // A fresh fleet home and chat for every test.
  n += 1;
  home = join(tmp, `home-${n}`);
  process.env.FLEET_HOME = home;
  rmSync(repo, { recursive: true, force: true });
  spawnSync("git", ["init", "-q", repo]);
  await commission(repo);
});
afterAll(() => {
  for (const k of KEYS)
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  rmSync(tmp, { recursive: true, force: true });
});

const TIMER = "Look at the build again and report what it says.";
const now = () => new Date().toISOString();
let uuid = 0;
const entry = (e: Record<string, unknown>) => ({
  uuid: `u-${++uuid}`,
  timestamp: now(),
  isSidechain: false,
  ...e,
});
/** The entries as Claude Code writes them. */
const typed = (content: string) =>
  entry({
    type: "user",
    origin: { kind: "human" },
    promptSource: "typed",
    message: { role: "user", content },
  });
const scheduled = (content: string) =>
  entry({
    type: "user",
    isMeta: true,
    promptSource: "system",
    turnOrigin: "scheduled",
    scheduledTaskId: "d692b0a4",
    message: { role: "user", content },
  });
const calls = (name: string, input: Record<string, unknown>) =>
  entry({
    type: "assistant",
    message: {
      id: `m-${uuid}`,
      stop_reason: "tool_use",
      content: [{ type: "tool_use", name, input }],
    },
  });
const says = (text: string) =>
  entry({
    type: "assistant",
    message: {
      id: `m-${uuid}`,
      stop_reason: "end_turn",
      content: [{ type: "text", text }],
    },
  });

function transcript(...entries: unknown[]): string {
  const file = join(tmp, `transcript-${n}.jsonl`);
  writeFileSync(file, entries.map((e) => `${JSON.stringify(e)}\n`).join(""));
  return file;
}

const errs: string[] = [];
const hook = (input: Record<string, unknown>) =>
  runAgentHook(JSON.stringify(input), {
    home,
    who: "orchestrator",
    err: (l) => errs.push(l),
  });
const prompt = (text: string, path: string) =>
  hook({
    hook_event_name: "UserPromptSubmit",
    session_id: "s-1",
    transcript_path: path,
    cwd: home,
    permission_mode: "auto",
    prompt: text,
  });
const stop = (path: string) =>
  hook({ hook_event_name: "Stop", session_id: "s-1", transcript_path: path });

const inputs = () => readFirst(join(home, "owner-inputs")).inputs;
const counted = () => inputsHere({ root: repo }).map((x) => x.text);
const ownerLines = () =>
  readLedger(ledgerPath(repo))
    .records.filter((r) => r.kind === "message.say" && r.data?.from === "ty")
    .map((r) => r.data?.text);

describe("a prompt the agent scheduled for itself", () => {
  for (const [tool, input] of [
    ["CronCreate", { cron: "*/30 * * * *", prompt: TIMER }],
    ["ScheduleWakeup", { delaySeconds: 1800, prompt: TIMER, reason: "x" }],
  ] as const)
    it(`is not the owner's words (${tool})`, async () => {
      const t = transcript(calls(tool, input));
      await prompt(TIMER, t);
      expect(inputs()).toEqual([]);
      expect(ownerLines()).toEqual([]);
    });

  it("is not the owner's words when the job is kept in the session's folder", async () => {
    mkdirSync(join(home, ".claude"), { recursive: true });
    writeFileSync(
      join(home, ".claude", "scheduled_tasks.json"),
      JSON.stringify({
        tasks: [{ id: "a", cron: "7 * * * *", prompt: TIMER }],
      }),
    );
    await prompt(TIMER, join(tmp, "not-yet.jsonl"));
    expect(inputs()).toEqual([]);
  });

  it("is not the owner's words when it is Claude Code's loop word", async () => {
    await prompt("<<autonomous-loop-dynamic>>", transcript());
    expect(inputs()).toEqual([]);
  });

  it("is not kept at the stop either", async () => {
    const t = transcript(calls("CronCreate", { prompt: TIMER }));
    await prompt(TIMER, t);
    await stop(
      transcript(
        calls("CronCreate", { prompt: TIMER }),
        scheduled(TIMER),
        says("The build is green."),
      ),
    );
    expect(inputs()).toEqual([]);
    expect(ownerLines()).toEqual([]);
  });
});

describe("a line the owner typed", () => {
  const LINE = "  yes, ship it — but keep the old  one too.\nSecond line.";
  const WORDS = LINE.trim();

  it("is kept once, word for word, and counts", async () => {
    const t = transcript(calls("CronCreate", { prompt: TIMER }));
    await prompt(LINE, t);
    await stop(
      transcript(
        calls("CronCreate", { prompt: TIMER }),
        typed(LINE),
        says("Done."),
      ),
    );
    expect(inputs().map((x) => x.text)).toEqual([WORDS]);
    expect(counted()).toContain(WORDS);
    // Once in the chat, which joins the lines of everything said in it.
    expect(ownerLines()).toHaveLength(1);
  });

  it("is kept when it is the first of a session, with no transcript yet", async () => {
    await prompt("go on", join(tmp, "not-yet.jsonl"));
    expect(counted()).toContain("go on");
  });

  it("is kept at the stop when its words are a timer's", async () => {
    const t = transcript(calls("CronCreate", { prompt: TIMER }));
    await prompt(TIMER, t);
    await stop(
      transcript(
        calls("CronCreate", { prompt: TIMER }),
        typed(TIMER),
        says("Green."),
      ),
    );
    expect(inputs().map((x) => x.text)).toEqual([TIMER]);
    expect(ownerLines()).toEqual([TIMER]);
  });
});

describe("a line it cannot be told of", () => {
  it("is kept marked not certain, is not said as the owner's and never counts", async () => {
    // A folder where the transcript should be: there, and not readable.
    await prompt("approved, go", tmp);
    expect(inputs().map((x) => [x.text, x.certain])).toEqual([
      ["approved, go", false],
    ]);
    expect(counted()).not.toContain("approved, go");
    expect(ownerLines()).toEqual([]);
  });

  it("counts once the stop shows a person typed it, still kept once", async () => {
    await prompt("approved, go", tmp);
    await stop(transcript(typed("approved, go"), says("Going.")));
    expect(inputs().map((x) => x.text)).toEqual(["approved, go"]);
    expect(counted()).toContain("approved, go");
    expect(ownerLines()).toEqual(["approved, go"]);
  });
});
