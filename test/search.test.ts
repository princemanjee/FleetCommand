// `fleetctl search` and `--deep` (task P19.SS2.SH1.T1, ticket 28). MemPalace and Hindsight are stand-in
// HTTP services on loopback speaking their real protocols; no model, network or real fleet is touched.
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
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import {
  deepArgv,
  deepEnv,
  handleMcpMessage,
  isReadOnlyCommand,
  MCP_TOOL_ID,
  parseDeepStream,
  READ_ONLY_ENV,
  readOnlyRefusal,
} from "../src/deep-search.ts";
import { appendEvent } from "../src/ledger.ts";
import { designate, localSector } from "../src/memory-alpha.ts";
import { type RemoteOptions, setRoute } from "../src/memory-remote.ts";
import { planPath } from "../src/plan-store.ts";
import { memPalaceHits, search } from "../src/search.ts";
import { runSearchCommand } from "../src/search-cli.ts";

setDefaultTimeout(60_000);

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-search-")));
const servers: Server[] = [];
afterAll(() => {
  for (const s of servers) {
    s.closeAllConnections();
    s.close();
  }
  rmSync(base, { recursive: true, force: true });
});

let n = 0;
async function sampleProject(): Promise<string> {
  const dir = join(base, `repo${n++}`);
  mkdirSync(dir);
  const r = spawnSync("git", ["init", "-q"], {
    cwd: dir,
    env: { ...process.env, GIT_CONFIG_COUNT: "0" },
  });
  if (r.status !== 0) throw new Error("git init failed");
  commission(dir, { fleetHome: join(base, "fleet-home") });
  const plan = {
    title: "Sample",
    project: "sample",
    labels: {
      epic: "Planet",
      feature: "Space Station",
      sprint: "Ship",
      task: "Task",
      item: "Target",
    },
    items: [
      {
        id: "P1",
        level: "epic",
        parent: null,
        title: "Wombat burrows",
        status: "doing",
        desc: "",
      },
      {
        id: "P1.SS1.SH1.T1",
        level: "task",
        parent: null,
        title: "Paint the hull",
        status: "backlog",
        desc: "Nothing about marsupials here.",
      },
      {
        id: "P1.SS1.SH1.T1.D1",
        level: "task",
        parent: null,
        title: "Decision: colour",
        status: "backlog",
        desc: "",
        hold: {
          origin: "P1.SS1.SH1.T1",
          prompt: "Should the wombat logo be grey or brown?",
          options: ["grey", "brown"],
          reasons: "grey matches",
          state: "open",
        },
      },
    ],
  };
  writeFileSync(planPath(dir), JSON.stringify(plan));
  const o = { mirrorDir: null };
  await appendEvent(
    dir,
    {
      kind: "ship.report",
      actor: "cmd-P1.SS1.SH1.T1",
      data: { state: "done", line: "Fed the wombat and painted the hull" },
    },
    o,
  );
  await appendEvent(
    dir,
    {
      kind: "memory.remember",
      data: { text: "The wombat likes carrots", tags: [] },
    },
    o,
  );
  await appendEvent(
    dir,
    {
      kind: "ship.report",
      actor: "cmd-x",
      data: { state: "working", line: "unrelated" },
    },
    o,
  );
  return dir;
}

function listen(
  handler: (body: Record<string, unknown>, url: string) => unknown,
): Promise<string> {
  const s = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      const body =
        text === "" ? {} : (JSON.parse(text) as Record<string, unknown>);
      const ans = handler(body, req.url ?? "");
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(ans));
    });
  });
  servers.push(s);
  return new Promise((resolve) =>
    s.listen(0, "127.0.0.1", () =>
      resolve(`http://127.0.0.1:${(s.address() as { port: number }).port}`),
    ),
  );
}

/** MemPalace's hub: JSON-RPC tools/call `mempalace_search` at /mcp, answering MemPalace's result shape. */
async function fakeMemPalace(): Promise<string> {
  const drawers = [
    {
      wing: "fleet-lessons",
      room: "fleet",
      text: "Lesson: L-1\nEntry: lesson:L-1\n\nWords: never feed the wombat after dark",
      source_file: "lesson:L-1",
    },
    { wing: "other", room: "misc", text: "nothing to see", source_file: "x" },
  ];
  return listen((msg) => {
    const p = msg.params as { name: string; arguments: { query: string } };
    const q = p.arguments.query.toLowerCase();
    const results = drawers
      .filter((d) => d.text.toLowerCase().includes(q))
      .map((d) => ({ ...d, similarity: 0.8 }));
    return {
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        content: [
          { type: "text", text: JSON.stringify({ query: q, results }) },
        ],
      },
    };
  });
}

/** Hindsight's recall endpoint. */
async function fakeHindsight(): Promise<string> {
  return listen((body, url) => {
    if (!url.endsWith("/memories/recall")) return {};
    return {
      results: [
        {
          id: "mem-1",
          text: `Recalled: the wombat lesson for ${String(body.query)}`,
          document_id: "lesson:L-1",
          context: "lesson",
        },
      ],
    };
  });
}

/** This fleet reaches the hub on the other Sector by the default route; the stand-in tunnel leads to `url`. */
function memPalaceOptions(url: string): RemoteOptions {
  const fleetHome = join(base, `mp-home-${n++}`);
  mkdirSync(fleetHome, { recursive: true });
  const o = { fleetHome, home: base, env: {} };
  designate(localSector() === "windows" ? "macos" : "windows", o);
  setRoute({ mode: "tunnel", address: "http://127.0.0.1:8765" }, o);
  return {
    ...o,
    token: "t",
    openTunnel: async () => ({ base: url, close: () => {} }),
  };
}

describe("fleetctl search", () => {
  test("finds a word in a plan title, a report, a decision, the ledger and a MemPalace drawer in one list", async () => {
    const root = await sampleProject();
    const r = await search(root, "wombat", {
      memPalace: memPalaceOptions(await fakeMemPalace()),
      hindsightRecall: async () => ({ results: [] }),
    });
    const by = (s: string) => r.hits.filter((h) => h.source === s);
    expect(by("plan").map((h) => h.id)).toEqual(["P1"]);
    expect(by("decision").map((h) => h.id)).toEqual(["P1.SS1.SH1.T1.D1"]);
    expect(by("report")).toHaveLength(1);
    expect(by("report")[0]?.text).toContain("Fed the wombat");
    expect(by("ledger").map((h) => h.title)).toEqual(["memory.remember"]);
    expect(by("mempalace").map((h) => h.id)).toEqual(["lesson:L-1"]);
    expect(by("mempalace")[0]?.title).toBe("fleet-lessons/fleet");
    // A task that never mentions the word is not listed; ranked best first.
    expect(r.hits.some((h) => h.id === "P1.SS1.SH1.T1")).toBe(false);
    const scores = r.hits.map((h) => h.score);
    expect([...scores].sort((a, b) => b - a)).toEqual(scores);
    expect(r.notes).toEqual([]);
  });

  test("Hindsight recall results appear when the service is up", async () => {
    const root = await sampleProject();
    const url = await fakeHindsight();
    const r = await search(root, "wombat", {
      sources: ["hindsight"],
      hindsight: { baseUrl: url, env: {} },
    });
    expect(r.hits).toHaveLength(1);
    expect(r.hits[0]).toMatchObject({ source: "hindsight", id: "lesson:L-1" });
    expect(r.searched).toEqual(["hindsight"]);
    expect(r.notes).toEqual([]);
  });

  test("Hindsight and MemPalace are skipped with a note when down; the rest still answers", async () => {
    const root = await sampleProject();
    const dead = "http://127.0.0.1:1";
    const r = await search(root, "wombat", {
      hindsight: { baseUrl: dead, env: {}, timeoutMs: 2000 },
      memPalace: memPalaceOptions(dead),
      remoteTimeoutMs: 5000,
    });
    expect(r.hits.some((h) => h.source === "plan")).toBe(true);
    expect(r.notes.some((x) => x.startsWith("Hindsight skipped: "))).toBe(true);
    expect(r.notes.some((x) => x.startsWith("MemPalace skipped: "))).toBe(true);
    expect(r.searched).toEqual([
      "plan",
      "report",
      "decision",
      "ledger",
      "mailbox",
    ]);
  });

  test("the command prints one labelled line per hit, then the notes; --json and --source work", async () => {
    const root = await sampleProject();
    const out: string[] = [];
    const err: string[] = [];
    const io = {
      out: (l: string) => out.push(l),
      err: (l: string) => err.push(l),
      search: {
        memPalaceSearch: async () => {
          throw new Error("hub down");
        },
        hindsightRecall: async () => ({ results: [] }),
      },
    };
    expect(await runSearchCommand(["wombat", "--root", root], io)).toBe(0);
    expect(out.some((l) => l.startsWith("[plan] P1  Wombat burrows"))).toBe(
      true,
    );
    expect(out.some((l) => l.startsWith("[decision] P1.SS1.SH1.T1.D1"))).toBe(
      true,
    );
    expect(out.some((l) => l.startsWith("[report] "))).toBe(true);
    expect(out.at(-1)).toBe("note: MemPalace skipped: hub down");
    out.length = 0;
    expect(
      await runSearchCommand(
        ["wombat", "--root", root, "--source", "decision", "--json"],
        io,
      ),
    ).toBe(0);
    const j = JSON.parse(out.join("\n")) as { hits: { source: string }[] };
    expect(j.hits.map((h) => h.source)).toEqual(["decision"]);
    expect(await runSearchCommand(["--root", root], io)).toBe(1);
    expect(await runSearchCommand(["x", "--source", "nope"], io)).toBe(1);
    expect(err.join("\n")).toContain("unknown source nope");
  });

  test("MemPalace answers in other shapes are still read", () => {
    expect(memPalaceHits("plain text", "x")).toEqual([]);
    const h = memPalaceHits(
      [{ content: "Entry: report:T9\nthe word", wing: "w", room: "r" }],
      "word",
    );
    expect(h[0]?.id).toBe("report:T9");
  });
});

describe("deep search locks", () => {
  test("only read-only commands pass", () => {
    for (const ok of [
      ["search", "wombat"],
      ["task", "list"],
      ["task", "show", "P1"],
      ["lesson", "recall", "x"],
      ["--version"],
    ])
      expect(isReadOnlyCommand(ok)).toBe(true);
    for (const no of [
      ["task", "add", "x"],
      ["report", "done", "x"],
      ["answer", "P1", "1"],
      ["search", "--deep", "x"],
      ["search", "mcp"],
      ["search", "x", "--fleet", "mac"],
      ["lesson", "add", "x"],
      ["dispatch", "P1"],
      [],
    ])
      expect(isReadOnlyCommand(no)).toBe(false);
  });

  test("with FLEETCTL_READ_ONLY=1 fleetctl itself refuses a writing command", async () => {
    const root = await sampleProject();
    const before = readFileSync(planPath(root), "utf8");
    expect(readOnlyRefusal(["task", "add", "x"], {})).toBeUndefined();
    expect(
      readOnlyRefusal(["task", "add", "x"], { [READ_ONLY_ENV]: "1" }),
    ).toContain("refused: fleetctl task add x");
    const prev = process.env[READ_ONLY_ENV];
    process.env[READ_ONLY_ENV] = "1";
    const err: string[] = [];
    try {
      const code = await main(
        ["task", "add", "--root", root, "Written by deep search"],
        () => {},
        (l) => err.push(l),
      );
      expect(code).toBe(1);
    } finally {
      if (prev === undefined) delete process.env[READ_ONLY_ENV];
      else process.env[READ_ONLY_ENV] = prev;
    }
    expect(err.join("\n")).toContain("read-only session");
    expect(readFileSync(planPath(root), "utf8")).toBe(before);
  });

  test("the MCP tool lists one tool, refuses a writing command and runs a reading one", async () => {
    const ran: string[][] = [];
    const run = async (args: string[]) => {
      ran.push(args);
      return { code: 0, out: "[plan] P1  Wombat burrows: x" };
    };
    const list = await handleMcpMessage(
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      "/r",
      run,
    );
    const tools = (list?.result as { tools: { name: string }[] }).tools;
    expect(tools.map((t) => t.name)).toEqual(["fleetctl"]);
    const refused = await handleMcpMessage(
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "fleetctl", arguments: { args: ["task", "add", "x"] } },
      },
      "/r",
      run,
    );
    expect(refused?.result).toMatchObject({ isError: true });
    expect(ran).toEqual([]);
    const ok = await handleMcpMessage(
      {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "fleetctl",
          arguments: { args: ["fleetctl", "search", "wombat"] },
        },
      },
      "/r",
      run,
    );
    expect(ok?.result).toMatchObject({ isError: false });
    expect(ran).toEqual([["search", "wombat"]]);
    expect(
      await handleMcpMessage(
        { jsonrpc: "2.0", method: "notifications/initialized" },
        "/r",
        run,
      ),
    ).toBeUndefined();
  });

  test("claude runs Haiku with no built-in tools, only the fleet tool, and never asks", () => {
    const a = deepArgv("/tmp/mcp.json");
    const at = (f: string) => a[a.indexOf(f) + 1];
    expect(at("--model")).toBe("haiku");
    expect(at("--tools")).toBe("");
    expect(at("--allowedTools")).toBe(MCP_TOOL_ID);
    expect(at("--permission-mode")).toBe("dontAsk");
    expect(at("--setting-sources")).toBe("");
    expect(a).toContain("--strict-mcp-config");
    const env = deepEnv({
      PATH: "p",
      ANTHROPIC_API_KEY: "k",
      ANTHROPIC_BASE_URL: "http://omniroute",
      ANTHROPIC_AUTH_TOKEN: "t",
    });
    expect(env).toMatchObject({ PATH: "p", [READ_ONLY_ENV]: "1" });
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.ANTHROPIC_BASE_URL).toBeUndefined();
    expect(env.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
  });

  test("the answer comes back with the record ids it used; ids no tool returned are set apart", () => {
    const lines = [
      { type: "system", subtype: "init", model: "claude-haiku-5-5" },
      {
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: "tu1",
              name: MCP_TOOL_ID,
              input: { args: ["search", "wombat"] },
            },
            {
              type: "tool_use",
              id: "tu2",
              name: MCP_TOOL_ID,
              input: { args: ["task", "add", "x"] },
            },
          ],
        },
      },
      {
        type: "user",
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: "tu1",
              content: [{ type: "text", text: "[plan] P1  Wombat burrows: x" }],
            },
            {
              type: "tool_result",
              tool_use_id: "tu2",
              is_error: true,
              content: [{ type: "text", text: "refused: fleetctl task add x" }],
            },
          ],
        },
      },
      {
        type: "result",
        subtype: "success",
        is_error: false,
        result: "Wombats are planned [P1].\nIDS: P1, P9",
        total_cost_usd: 0.001,
      },
    ].map((x) => JSON.stringify(x));
    const r = parseDeepStream(lines);
    expect(r.ok).toBe(true);
    expect(r.answer).toBe("Wombats are planned [P1].");
    expect(r.ids).toEqual(["P1"]);
    expect(r.unverifiedIds).toEqual(["P9"]);
    expect(r.calls.map((c) => [c.args.join(" "), c.refused])).toEqual([
      ["search wombat", false],
      ["task add x", true],
    ]);
    expect(r.model).toBe("claude-haiku-5-5");
  });

  test("a run whose tool server failed is an error, not an answer", () => {
    const r = parseDeepStream(
      [
        {
          type: "system",
          subtype: "init",
          mcp_servers: [{ name: "fleet", status: "failed" }],
        },
        {
          type: "result",
          subtype: "success",
          is_error: false,
          result: "Made up [P1].\nIDS: P1",
        },
      ].map((x) => JSON.stringify(x)),
    );
    expect(r.ok).toBe(false);
    expect(r.error).toContain("did not start");
    expect(r.ids).toEqual([]);
  });

  test("the real MCP server starts under FLEETCTL_READ_ONLY=1, runs a search and refuses a write", async () => {
    const root = await sampleProject();
    const msgs = [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "fleetctl",
          arguments: { args: ["search", "wombat", "--source", "plan"] },
        },
      },
      {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "fleetctl", arguments: { args: ["task", "add", "x"] } },
      },
    ];
    const r = spawnSync(
      process.execPath,
      [
        join(import.meta.dir, "..", "src", "cli.ts"),
        "search",
        "mcp",
        "--root",
        root,
      ],
      {
        input: `${msgs.map((m) => JSON.stringify(m)).join("\n")}\n`,
        encoding: "utf8",
        env: { ...process.env, [READ_ONLY_ENV]: "1" },
        timeout: 60_000,
      },
    );
    expect(r.stderr).not.toContain("read-only session");
    const ans = new Map(
      r.stdout
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as { id: number; result: unknown })
        .map((a) => [a.id, a.result] as const),
    );
    const text = (id: number) =>
      (ans.get(id) as { content: { text: string }[] }).content[0]?.text ?? "";
    expect(text(2)).toContain("[plan] P1  Wombat burrows");
    expect(text(3)).toStartWith("refused: fleetctl task add x");
  });

  test("--deep prints the answer, the record ids and what it ran", async () => {
    const root = await sampleProject();
    const out: string[] = [];
    const code = await runSearchCommand(
      ["--deep", "what about wombats?", "--root", root],
      {
        out: (l) => out.push(l),
        err: () => {},
        deep: async () => ({
          ok: true,
          answer: "Planned [P1].",
          ids: ["P1"],
          unverifiedIds: [],
          calls: [{ args: ["search", "wombat"], result: "", refused: false }],
          denied: [],
        }),
      },
    );
    expect(code).toBe(0);
    expect(out).toEqual([
      "Planned [P1].",
      "",
      "record ids: P1",
      "ran: fleetctl search wombat",
    ]);
  });
});
