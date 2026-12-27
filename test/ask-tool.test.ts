// Task P21.SS1.SH1.T1: the ask tool. `ask_owner` holds a question on the agent's own Task (the same hold as
// `fleetctl report needs-decision`), waits for `fleetctl answer`, returns the chosen options and words, and on
// timeout tells the agent to go on with its recommendation while the hold stays open.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ASK_INPUT_SCHEMA,
  ASK_TOOL,
  REPORT_TOOL,
  askOwner,
  handleRpc,
  parseAsk,
  runAsk,
  serveAsk,
} from "../src/ask-tool.ts";
import { MAX_OPTIONS, MIN_OPTIONS } from "../src/decision-options.ts";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { askMcpServer } from "../src/dispatch.ts";
import { openHolds } from "../src/hold.ts";
import { type Plan, planPath } from "../src/plan-store.ts";
import { commitBerthWork } from "./berth-work.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-ask-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const fleetHome = join(base, "home");
const T1 = "P1.SS1.SH1.T1";

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

function plan(): Plan {
  const lvl = (
    id: string,
    level: "epic" | "feature" | "sprint",
    parent: string | null,
  ) => ({ id, level, parent, title: id, status: "doing" as const, desc: "" });
  return {
    title: "t",
    project: "p",
    labels: {
      epic: "Planet",
      feature: "Space Station",
      sprint: "Ship",
      task: "Task",
      item: "Target",
    },
    items: [
      lvl("P1", "epic", null),
      lvl("P1.SS1", "feature", "P1"),
      lvl("P1.SS1.SH1", "sprint", "P1.SS1"),
      {
        id: T1,
        level: "task" as const,
        parent: "P1.SS1.SH1",
        title: "Task",
        status: "doing" as const,
        desc: "",
        ref: 1,
        after: [],
        priority: "normal" as const,
      },
    ],
  };
}

let n = 0;
function repo(): { root: string; berth: string } {
  const root = join(base, `r${n++}`);
  mkdirSync(root, { recursive: true });
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.name", "Test");
  git(root, "config", "user.email", "test@example.invalid");
  writeFileSync(join(root, "README.md"), "x\n");
  git(root, "add", "README.md");
  git(root, "commit", "-q", "-m", "start");
  commission(root, { fleetHome });
  mkdirSync(join(root, ".fleet", "ledger"), { recursive: true });
  writeFileSync(planPath(root), `${JSON.stringify(plan(), null, 1)}\n`);
  const berth = join(root, ".fleet", "spacedock", `cmd-${T1}`);
  git(root, "worktree", "add", "-q", "-b", `fleet/cmd/${T1}`, berth);
  return { root, berth };
}

const QUESTION = {
  questions: [
    {
      question: "Files or a database?",
      options: [
        { label: "Files", reason: "Simplest" },
        { label: "Database", reason: "Queryable" },
      ],
      recommend: [1],
    },
  ],
};

const callOpts = (berth: string) => ({
  cwd: berth,
  push: false,
  transcripts: null,
  mirrorDir: null,
});

async function answer(root: string, ...args: string[]) {
  const err: string[] = [];
  const code = await main(
    // As the Decisions page sends it: the owner may answer a question that a level holds (task P28.SS5.SH1.T1).
    ["answer", ...args, "--by", "fleet-admiral", "--root", root],
    () => {},
    (l) => err.push(l),
  );
  return { code, err: err.join("\n") };
}

describe("the call's shape", () => {
  test("the schema's option limits are the decision's", () => {
    const o = ASK_INPUT_SCHEMA.properties.questions.items.properties
      .options as { minItems: number; maxItems: number };
    expect([o.minItems, o.maxItems]).toEqual([MIN_OPTIONS, MAX_OPTIONS]);
  });

  test("a good call parses; a bad one says what is wrong", () => {
    expect(parseAsk(QUESTION)).toHaveLength(1);
    expect(() => parseAsk({})).toThrow("1 to 4 questions");
    expect(() =>
      parseAsk({ questions: Array(5).fill(QUESTION.questions[0]) }),
    ).toThrow("at most 4");
    const q = QUESTION.questions[0] as (typeof QUESTION.questions)[0];
    expect(() =>
      parseAsk({ questions: [{ ...q, options: [q.options[0]] }] }),
    ).toThrow("2 to 4");
    expect(() => parseAsk({ questions: [{ ...q, recommend: [] }] })).toThrow(
      "recommended",
    );
    expect(() =>
      parseAsk({
        questions: [
          { ...q, options: [{ label: "A", reason: "" }, q.options[1]] },
        ],
      }),
    ).toThrow("no reason");
  });

  test("a refused call comes back as an error result, not a crash", async () => {
    const r = await runAsk({ questions: [] });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("refused");
  });
});

describe("holding and waiting", () => {
  test("a call holds a decision on the Task, and an answer comes back to the waiting call", async () => {
    const { root, berth } = repo();
    let answered = false;
    const out = await askOwner(parseAsk(QUESTION), {
      ...callOpts(berth),
      timeoutS: 60,
      pollMs: 1,
      sleep: async () => {
        // The owner answers with `fleetctl answer <id> --option 1` while the call waits.
        const holds = openHolds(root);
        expect(holds).toHaveLength(1);
        expect(holds[0]).toMatchObject({
          id: `${T1}.D1`,
          prompt: "Files or a database?",
          gates: { id: T1 },
        });
        if (!answered) {
          answered = true;
          const r = await answer(
            root,
            `${T1}.D1`,
            "--option",
            "1",
            "--words",
            "Files, keep it simple",
          );
          expect(r.err).toBe("");
          expect(r.code).toBe(0);
        }
      },
    });
    expect(out[0]).toMatchObject({
      id: `${T1}.D1`,
      answer: { chosen: ["Files"], words: expect.stringContaining("Files") },
    });
    expect(openHolds(root)).toHaveLength(0);
  });

  test("a timeout tells the agent to go on with its recommendation and the hold stays open", async () => {
    const { root, berth } = repo();
    const r = await runAsk(QUESTION, {
      ...callOpts(berth),
      timeoutS: 0.01,
      pollMs: 1,
    });
    expect(r.isError).toBe(false);
    expect(r.text).toContain("Go on with your own recommendation (Files)");
    expect(r.text).toContain("say so in your next report");
    expect(openHolds(root).map((h) => h.id)).toEqual([`${T1}.D1`]);
  });

  test("up to four questions are held together and answered one by one", async () => {
    const { root, berth } = repo();
    const two = {
      questions: [
        QUESTION.questions[0],
        { ...QUESTION.questions[0], question: "Which format?" },
      ],
    };
    let step = 0;
    const out = await askOwner(parseAsk(two), {
      ...callOpts(berth),
      timeoutS: 60,
      pollMs: 1,
      sleep: async () => {
        step++;
        if (step === 1) {
          expect(openHolds(root).map((h) => h.id)).toEqual([
            `${T1}.D1`,
            `${T1}.D2`,
          ]);
          await answer(root, `${T1}.D1`, "--option", "1", "--words", "one");
        }
        if (step === 2)
          await answer(root, `${T1}.D2`, "--option", "2", "--words", "two");
      },
    });
    expect(out.map((o) => ("answer" in o ? o.answer.chosen : null))).toEqual([
      ["Files"],
      ["Database"],
    ]);
  });
});

describe("the MCP server", () => {
  test("initialize and tools/list name the tool", async () => {
    const init = await handleRpc({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-03-26" },
    });
    expect(init).toMatchObject({
      result: { protocolVersion: "2025-03-26", capabilities: { tools: {} } },
    });
    const list = (await handleRpc({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/list",
    })) as { result: { tools: { name: string }[] } };
    expect(list.result.tools.map((t) => t.name)).toEqual([
      ASK_TOOL,
      REPORT_TOOL,
    ]);
    expect(
      await handleRpc({ jsonrpc: "2.0", method: "notifications/initialized" }),
    ).toBeUndefined();
  });

  test("over stdio lines: a tool call returns the answer as its text", async () => {
    const { root, berth } = repo();
    const lines: string[] = [];
    const input = (async function* () {
      yield `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })}\n`;
      yield `${JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: ASK_TOOL, arguments: QUESTION },
      })}\n`;
    })();
    let answered = false;
    await serveAsk(input, (l) => lines.push(l), {
      ...callOpts(berth),
      timeoutS: 60,
      pollMs: 1,
      sleep: async () => {
        if (answered || openHolds(root).length === 0) return;
        answered = true;
        await answer(root, `${T1}.D1`, "--option", "2", "--words", "Database");
      },
    });
    const call = lines.map((l) => JSON.parse(l)).find((m) => m.id === 2) as {
      result: { content: { text: string }[]; isError: boolean };
    };
    expect(call.result.isError).toBe(false);
    expect(call.result.content[0]?.text).toContain("Chosen: Database");
  });
});

describe("report_status (task P23.SS1.SH1.T10)", () => {
  const records = (root: string) =>
    readFileSync(join(root, ".fleet", "ledger", "events.jsonl"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map(
        (l) => JSON.parse(l) as { kind: string; data: Record<string, string> },
      );
  const call = (berth: string, args: unknown) =>
    handleRpc(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: REPORT_TOOL, arguments: args },
      },
      callOpts(berth),
    ) as Promise<{ result: { content: { text: string }[]; isError: boolean } }>;

  test("a done report lands in the ledger, as fleetctl report done does", async () => {
    const { root, berth } = repo();
    commitBerthWork(berth);
    const r = await call(berth, { state: "done", line: "read-only work done" });
    expect(r.result.isError).toBe(false);
    expect(r.result.content[0]?.text).toContain("Reported done");
    const done = records(root).filter((x) => x.kind === "ship.report");
    // The record carries the commit the berth is at (task P30.SS1.SH1.T67).
    const at = spawnSync("git", ["rev-parse", "HEAD"], {
      cwd: berth,
      encoding: "utf8",
    }).stdout.trim();
    expect(at).toMatch(/^[0-9a-f]{40}$/);
    expect(done.map((x) => x.data)).toEqual([
      {
        state: "done",
        line: "read-only work done",
        sha: at,
        // How many files the branch changes: at least the one the berth committed.
        changed: expect.any(Number),
      },
    ]);
  });

  test("blocked with a key, then resolved, close the same record", async () => {
    const { root, berth } = repo();
    await call(berth, { state: "blocked", line: "no access", key: "acc" });
    await call(berth, { state: "resolved", line: "got it", key: "acc" });
    expect(
      records(root)
        .filter((x) => x.kind === "ship.report")
        .map((x) => [x.data.state, x.data.key]),
    ).toEqual([
      ["blocked", "acc"],
      ["resolved", "acc"],
    ]);
  });

  test("a question state is refused (use ask_owner) and an empty line is refused", async () => {
    const { berth } = repo();
    const q = await call(berth, { state: "needs-decision", line: "A or B?" });
    expect(q.result.isError).toBe(true);
    expect(q.result.content[0]?.text).toContain("ask_owner");
    const e = await call(berth, { state: "done", line: "  " });
    expect(e.result.isError).toBe(true);
    expect(e.result.content[0]?.text).toContain("empty");
  });

  test("Pi's extension registers it, with its own tools entry and no shell", () => {
    const pi = SHIP_CLASSES.find((c) => c.name === "pi");
    const r = pi?.routing?.(
      {
        baseUrl: "http://x",
        key: "k",
        model: "omniroute/m",
        berth: "/b",
      } as never,
      "linux",
    );
    const ext = r?.files?.find((f) => f.path.endsWith("fleet-ask.ts"));
    expect(ext?.content).toContain('"report_status"');
    expect(ext?.content).toContain('spawn("fleetctl", argv');
  });
});

// adapters.ts is loaded after the CLI, as the program loads it (a direct first import hits an import cycle).
const { SHIP_CLASSES } = await import("../src/adapters.ts");

describe("every program lists the tool", () => {
  const server = askMcpServer(["/x/fleetctl"]);
  test("the server is this fleetctl started as mcp-ask", () => {
    expect(server).toEqual({
      name: "fleet-ask",
      command: "/x/fleetctl",
      args: ["mcp-ask"],
    });
  });
  test("Claude Code and Codex take it through mcpServer", () => {
    const claude = SHIP_CLASSES.find((c) => c.name === "claude-code");
    const cfg = JSON.parse(claude?.mcpServer?.(server)[1] as string);
    expect(cfg.mcpServers["fleet-ask"]).toEqual({
      command: "/x/fleetctl",
      args: ["mcp-ask"],
    });
    const codex = SHIP_CLASSES.find((c) => c.name === "codex");
    expect(codex?.mcpServer?.(server)).toContain(
      'mcp_servers.fleet-ask.command="/x/fleetctl"',
    );
  });
  test("OpenCode takes it in its config, merged with the route's own settings", () => {
    const oc = SHIP_CLASSES.find((c) => c.name === "opencode");
    const env = oc?.mcpEnv?.(server, {
      OPENCODE_CONFIG_CONTENT: JSON.stringify({ model: "starfleet/m" }),
    }) as Record<string, string>;
    const cfg = JSON.parse(env.OPENCODE_CONFIG_CONTENT as string);
    expect(cfg.model).toBe("starfleet/m");
    expect(cfg.mcp.servers["fleet-ask"]).toEqual({
      type: "local",
      command: ["/x/fleetctl", "mcp-ask"],
    });
  });
  test("Pi gets an extension that registers the tool", () => {
    const pi = SHIP_CLASSES.find((c) => c.name === "pi");
    const r = pi?.routing?.(
      {
        baseUrl: "http://x",
        key: "k",
        model: "omniroute/m",
        berth: "/b",
      } as never,
      "linux",
    );
    const ext = r?.files?.find((f) => f.path.endsWith("fleet-ask.ts"));
    expect(ext?.content).toContain("registerTool");
    expect(ext?.content).toContain('"ask_owner"');
    expect(ext?.content).toContain('"ask-owner"');
  });
});
