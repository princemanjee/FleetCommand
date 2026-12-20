// Plan task P15.SS3.SH1.T3: the Director also learns from the PRM library and from past chats.
// A throwaway library folder (rule pack, a retrospective, the failure log) is read as standing lessons:
// an entry appears with its source, editing it changes the lesson, removing it removes it, and the
// fleet cannot remove or overwrite one. A throwaway Claude Code projects folder holds past transcripts:
// a fact only said there is found by `fleetctl search`, cited by id through deep search's read-only
// tool, with secrets removed and other projects' chats left unread. Nothing here reads the owner's real
// library, transcripts, Hindsight or fleet home. The same command in PowerShell and zsh:
// bun test test/lessons-library.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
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
import { commission } from "../src/commission.ts";
import {
  MCP_TOOL_ID,
  parseDeepStream,
  READ_ONLY_ENV,
} from "../src/deep-search.ts";
import { appendEvent } from "../src/ledger.ts";
import { runLessonCommand } from "../src/lesson-cli.ts";
import { gatherScanData } from "../src/lesson-scan.ts";
import { lessonsWakeBlock } from "../src/lesson-wake.ts";
import {
  addLesson,
  LessonError,
  loadActiveLessons,
  removeLesson,
} from "../src/lessons.ts";
import { loadLibraryLessons, markdownItems } from "../src/library-lessons.ts";
import { encodeProjectPath, findInPastChats } from "../src/past-chats.ts";
import { search } from "../src/search.ts";
import { holdsSecret, redactSecrets } from "../src/secrets-check.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-lesson-lib-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

let n = 0;
function newHome(): { fleetHome: string; home: string } {
  const root = join(base, `h${n++}`);
  const fleetHome = join(root, "fleet-home");
  mkdirSync(fleetHome, { recursive: true });
  return { fleetHome, home: root };
}

const RULE_PACK = [
  "# PRM rule pack",
  "",
  "Intro text that is not a rule.",
  "",
  "## 0. Precedence",
  "",
  "1. His current, explicit words.",
  "2. His Decisions-page answers.",
  "",
  "## 3. Finishing and landing work",
  "",
  "- Loop until it works, then land.",
  "- Merge at Task end, not mid-Task. Avoid conflicts",
  "  by talking to the other agents.",
  "",
  "| a | table |",
  "",
  "## 10. Talking to him",
  "",
  "- Be competent and direct.",
].join("\n");

const RETRO = [
  "---",
  "type: project",
  "---",
  "# Sample: retrospective",
  "",
  "## 3. What went well",
  "",
  "- Not a lesson section.",
  "",
  "## 7. Keep doing, change next time",
  "",
  "**Keep**",
  "- Quote the owner's words exactly.",
  "",
  "**Change**",
  "- Call a fix done only when it is seen in the real app.",
].join("\n");

const FAILURE_LOG = [
  "# Failure log",
  "",
  "## 2026-10-02, Project, an entry",
  "",
  "Not part of the pattern.",
  "",
  "## The pattern",
  "",
  "Nearly every entry is the same shape: **reasoning instead of reading**.",
  "",
  "Promises to try harder are not mechanisms.",
  "",
  "## 2026-10-06 — another entry",
  "",
  "Also not part of it.",
].join("\n");

function newLibrary(): string {
  const lib = join(base, `lib${n++}`);
  mkdirSync(join(lib, "skills", "prm-rules"), { recursive: true });
  mkdirSync(join(lib, "wiki", "projects"), { recursive: true });
  writeFileSync(join(lib, "skills", "prm-rules", "rule-pack.md"), RULE_PACK);
  writeFileSync(
    join(lib, "wiki", "projects", "sample-retrospective.md"),
    RETRO,
  );
  writeFileSync(join(lib, "wiki", "FAILURE-LOG.md"), FAILURE_LOG);
  return lib;
}

function gitRepo(): string {
  const dir = join(base, `repo${n++}`);
  mkdirSync(dir);
  const r = spawnSync("git", ["init", "-q"], {
    cwd: dir,
    env: { ...process.env, GIT_CONFIG_COUNT: "0" },
  });
  if (r.status !== 0) throw new Error("git init failed");
  return dir;
}

describe("PRM library lessons", () => {
  test("each rule-pack item, retrospective lesson and failure-log pattern paragraph becomes a lesson with its source", () => {
    const lib = newLibrary();
    const r = loadLibraryLessons({ libraryRoot: lib });
    expect(r.reachable).toBe(true);
    expect(r.lessons.map((l) => [l.id, l.meaning])).toEqual([
      ["lib:rule-pack:0.1", "His current, explicit words."],
      ["lib:rule-pack:0.2", "His Decisions-page answers."],
      ["lib:rule-pack:3.1", "Loop until it works, then land."],
      [
        "lib:rule-pack:3.2",
        "Merge at Task end, not mid-Task. Avoid conflicts by talking to the other agents.",
      ],
      ["lib:rule-pack:10.1", "Be competent and direct."],
      ["lib:retro:sample:1", "Keep: Quote the owner's words exactly."],
      [
        "lib:retro:sample:2",
        "Change: Call a fix done only when it is seen in the real app.",
      ],
      [
        "lib:failure-log:pattern:1",
        "Nearly every entry is the same shape: reasoning instead of reading.",
      ],
      [
        "lib:failure-log:pattern:2",
        "Promises to try harder are not mechanisms.",
      ],
    ]);
    const first = r.lessons[0];
    expect(first).toMatchObject({
      scope: "fleet",
      target: "fleet",
      source: "library:skills/prm-rules/rule-pack.md#0. Precedence",
    });
    expect(r.lessons[5]?.source).toBe(
      "library:wiki/projects/sample-retrospective.md#7. Keep doing, change next time",
    );
    expect(r.lessons[7]?.source).toBe(
      "library:wiki/FAILURE-LOG.md#The pattern",
    );
  });

  test("a missing library gives no lessons and says so; FLEETCTL_NO_LIBRARY=1 turns the search off", () => {
    const gone = loadLibraryLessons({ libraryRoot: join(base, "nowhere") });
    expect(gone).toMatchObject({
      lessons: [],
      reachable: false,
      expected: true,
    });
    const off = loadLibraryLessons({
      env: { FLEETCTL_NO_LIBRARY: "1" },
      home: join(base, "empty-home"),
    });
    expect(off).toMatchObject({ lessons: [], expected: false });
    const named = loadLibraryLessons({
      env: { FLEETCTL_PRM_LIBRARY: newLibrary(), FLEETCTL_NO_LIBRARY: "1" },
    });
    expect(named.lessons.length).toBe(9);
  });

  test("markdown items: nested bullets join their item, code blocks are skipped, a deeper heading stays in its section", () => {
    const md = [
      "## 1. One",
      "- a",
      "  - a nested",
      "```",
      "- not an item",
      "```",
      "### Sub",
      "- b",
      "## Other",
      "- c",
    ].join("\n");
    expect(
      markdownItems(md, (h) => h.startsWith("1.")).map((i) => i.text),
    ).toEqual(["a a nested", "b"]);
  });

  test("a library entry is in the lesson set with its source; editing the page updates it; removing it removes it; the wake carries only the change", async () => {
    const h = newHome();
    const lib = newLibrary();
    const o = {
      ...h,
      syncHindsight: false,
      syncMemPalace: false,
      includeHindsight: false,
      library: { libraryRoot: lib },
    };
    await addLesson(
      { id: "L-own", scope: "fleet", words: "a saved lesson" },
      o,
    );
    const before = await loadActiveLessons(o);
    expect(before.libraryReachable).toBe(true);
    const ids = before.lessons.map((l) => l.id);
    expect(ids).toContain("L-own");
    expect(ids).toContain("lib:rule-pack:3.1");
    expect(
      before.lessons.find((l) => l.id === "lib:rule-pack:3.1")?.source,
    ).toBe(
      "library:skills/prm-rules/rule-pack.md#3. Finishing and landing work",
    );

    const first = await lessonsWakeBlock(o);
    expect(first.text).toContain("the full set, 10");
    expect(first.text).toContain("L-own [fleet/fleet] a saved lesson");
    expect(first.text).toContain(
      "lib:rule-pack:3.1 [fleet/fleet] Loop until it works, then land.",
    );
    first.commit();
    expect((await lessonsWakeBlock(o)).text).toBe("");

    // Edit one item on the page: the same id, the new words, and only that change in the next wake.
    writeFileSync(
      join(lib, "skills", "prm-rules", "rule-pack.md"),
      RULE_PACK.replace(
        "- Loop until it works, then land.",
        "- Loop until it works, then land at once.",
      ),
    );
    const edited = await loadActiveLessons(o);
    expect(
      edited.lessons.find((l) => l.id === "lib:rule-pack:3.1")?.meaning,
    ).toBe("Loop until it works, then land at once.");
    const changed = await lessonsWakeBlock(o);
    expect(changed.text).toBe(
      "Lessons changed (precedents, never permission): ~ lib:rule-pack:3.1 [fleet/fleet] Loop until it works, then land at once..",
    );
    changed.commit();

    // Remove the talking section: its lesson is gone, and the wake says so.
    writeFileSync(
      join(lib, "skills", "prm-rules", "rule-pack.md"),
      RULE_PACK.replace(
        "- Loop until it works, then land.",
        "- Loop until it works, then land at once.",
      ).replace("## 10. Talking to him\n\n- Be competent and direct.", ""),
    );
    const removed = await loadActiveLessons(o);
    expect(removed.lessons.map((l) => l.id)).not.toContain(
      "lib:rule-pack:10.1",
    );
    const gone = await lessonsWakeBlock(o);
    expect(gone.text).toBe(
      "Lessons changed (precedents, never permission): - lib:rule-pack:10.1.",
    );
    gone.commit();

    // The library out of reach (a moved folder): its lessons are not reported removed.
    const away = { ...o, library: { libraryRoot: join(base, "moved-away") } };
    const quiet = await lessonsWakeBlock(away);
    expect(quiet.text).toBe("");
  });

  test("library lessons are read-only here: rm and add refuse them, and a ledger removal does not hide one", async () => {
    const h = newHome();
    const lib = newLibrary();
    const o = {
      ...h,
      syncHindsight: false,
      syncMemPalace: false,
      includeHindsight: false,
      library: { libraryRoot: lib },
    };
    await expect(removeLesson("lib:rule-pack:3.1", o)).rejects.toThrow(
      LessonError,
    );
    await expect(
      addLesson(
        { id: "lib:rule-pack:3.1", scope: "fleet", words: "overwrite" },
        o,
      ),
    ).rejects.toThrow("PRM library lesson id");

    // A memory.lesson_removed written by hand still does not hide the library's lesson.
    const root = gitRepo();
    commission(root, { fleetHome: h.fleetHome });
    await appendEvent(
      root,
      { kind: "memory.lesson_removed", data: { id: "lib:rule-pack:3.1" } },
      { mirrorDir: null },
    );
    const got = await loadActiveLessons({ ...o, root });
    expect(got.lessons.map((l) => l.id)).toContain("lib:rule-pack:3.1");
  });

  test("the lesson scan counts library lessons as known (never proposed again) and never writes one", () => {
    const h = newHome();
    const lib = newLibrary();
    const root = gitRepo();
    commission(root, { fleetHome: h.fleetHome });
    const data = gatherScanData(root, {
      ...h,
      env: { ...process.env, FLEETCTL_PRM_LIBRARY: lib },
    });
    expect(data.known).toContain("Loop until it works, then land.");
    expect(data.known).toContain("Promises to try harder are not mechanisms.");
  });

  test("fleetctl lesson list shows the library's entries with their source; rm of one is refused", async () => {
    const h = newHome();
    const lib = newLibrary();
    const out: string[] = [];
    const err: string[] = [];
    const io = {
      ...h,
      out: (l: string) => out.push(l),
      err: (l: string) => err.push(l),
      cwd: base,
      env: { ...process.env, FLEETCTL_NO_HINDSIGHT: "1" },
    };
    expect(await runLessonCommand(["list", "--library", lib], io)).toBe(0);
    expect(out).toContain(
      "lib:rule-pack:3.1  [fleet/fleet]  Loop until it works, then land.  (source: library:skills/prm-rules/rule-pack.md#3. Finishing and landing work)",
    );
    expect(
      out.some((l) =>
        l.startsWith("lib:retro:sample:1  [fleet/fleet]  Keep: Quote"),
      ),
    ).toBe(true);

    out.length = 0;
    expect(
      await runLessonCommand(["list", "--library", lib, "--json"], io),
    ).toBe(0);
    const json = JSON.parse(out.join("\n"));
    expect(json.library).toEqual({ reachable: true, root: lib });
    expect(json.lessons.length).toBe(9);

    out.length = 0;
    expect(
      await runLessonCommand(["list", "--library", join(base, "gone")], io),
    ).toBe(0);
    expect(out.at(-1)).toStartWith("note: the PRM library was not read");

    expect(await runLessonCommand(["rm", "lib:rule-pack:3.1"], io)).toBe(1);
    expect(err.at(-1)).toContain(
      "comes from the PRM library and is read-only here",
    );
  });

  test("a secret never goes in a lesson", async () => {
    const h = newHome();
    const key = `sk-${"a1B2c3D4e5F6g7H8i9J0k1L2"}`;
    expect(holdsSecret(`the key is ${key}`)).toBe(true);
    await expect(
      addLesson(
        { scope: "fleet", words: `use ${key} for the router` },
        { ...h, syncHindsight: false, syncMemPalace: false },
      ),
    ).rejects.toThrow("looks like a secret");
  });
});

describe("past chats", () => {
  const FACT = "zanzibar cutoff is 04:30 on Tuesdays";

  function transcriptLine(
    type: "user" | "assistant",
    content: unknown,
    uuid: string,
    sessionId = "5e551011-aaaa-bbbb-cccc-000000000001",
  ): string {
    return JSON.stringify({
      type,
      uuid,
      sessionId,
      timestamp: "2026-12-18T10:00:00.000Z",
      message: { role: type, content },
    });
  }

  function setup(): {
    root: string;
    fleetHome: string;
    home: string;
    projects: string;
  } {
    const h = newHome();
    const root = gitRepo();
    commission(root, { fleetHome: h.fleetHome });
    const projects = join(base, `claude${n++}`, "projects");
    const fm = join(
      projects,
      `${encodeProjectPath(root)}--fleet-home-first-mate`,
    );
    const cmd = join(
      projects,
      `${encodeProjectPath(root)}--fleet-spacedock-cmd-P1-SS1-SH1-T1`,
    );
    const other = join(projects, "W--Code-Github-SomeOtherProject");
    for (const d of [fm, cmd, other]) mkdirSync(d, { recursive: true });
    const key = `sk-${"z9Y8x7W6v5U4t3S2r1Q0p9O8"}`;
    writeFileSync(
      join(fm, "5e551011-aaaa-bbbb-cccc-000000000001.jsonl"),
      [
        JSON.stringify({ type: "ai-title", aiTitle: "zanzibar title line" }),
        transcriptLine("user", `Remember: the ${FACT}.`, "aaaa1111-0000"),
        transcriptLine(
          "assistant",
          [
            {
              type: "text",
              text: `Noted the zanzibar cutoff. Token was ${key}`,
            },
            {
              type: "tool_use",
              id: "t1",
              name: "Bash",
              input: { command: "echo zanzibar" },
            },
          ],
          "bbbb2222-0000",
        ),
        transcriptLine(
          "user",
          [
            {
              type: "tool_result",
              tool_use_id: "t1",
              content: "zanzibar tool output",
            },
          ],
          "cccc3333-0000",
        ),
      ].join("\n"),
    );
    writeFileSync(
      join(cmd, "c0ffee00-aaaa-bbbb-cccc-000000000002.jsonl"),
      transcriptLine(
        "assistant",
        [
          {
            type: "text",
            text: "Commander here: no zanzibar work in this berth.",
          },
        ],
        "dddd4444-0000",
        "c0ffee00-aaaa-bbbb-cccc-000000000002",
      ),
    );
    writeFileSync(
      join(other, "0ther000-aaaa-bbbb-cccc-000000000003.jsonl"),
      transcriptLine(
        "user",
        "zanzibar in another project",
        "eeee5555-0000",
        "0ther000-aaaa",
      ),
    );
    return { root, ...h, projects };
  }

  test("a fact only said in a past chat is found, labelled by where it was said, with secrets removed and tool output skipped", async () => {
    const s = setup();
    const lines = findInPastChats("zanzibar cutoff", {
      root: s.root,
      fleetHome: s.fleetHome,
      projectsDir: s.projects,
    });
    // The Commander's line says "zanzibar" too; the other project's line, the tool call, the tool
    // output and the title line are never read.
    expect(
      lines
        .map((l) => [l.id, l.where, l.role])
        .sort((a, b) => (a[0] as string).localeCompare(b[0] as string)),
    ).toEqual([
      ["chat:5e551011:aaaa1111", "first-mate", "user"],
      ["chat:5e551011:bbbb2222", "first-mate", "assistant"],
      ["chat:c0ffee00:dddd4444", "cmd-P1-SS1-SH1-T1", "assistant"],
    ]);
    expect(lines.find((l) => l.id === "chat:5e551011:bbbb2222")?.text).toBe(
      "Noted the zanzibar cutoff. Token was [secret removed]",
    );

    const r = await search(s.root, "zanzibar", {
      home: s.home,
      env: { FLEET_HOME: s.fleetHome },
      sources: ["chat"],
      pastChats: { projectsDir: s.projects },
    });
    expect(r.searched).toEqual(["chat"]);
    const ids = r.hits.map((h) => h.id);
    expect(ids).toContain("chat:5e551011:aaaa1111");
    expect(ids).toContain("chat:c0ffee00:dddd4444");
    // Another project's chat, the tool output and the title line are not read.
    expect(r.hits.some((h) => h.text.includes("another project"))).toBe(false);
    expect(r.hits.some((h) => h.text.includes("tool output"))).toBe(false);
    expect(r.hits.some((h) => h.text.includes("title line"))).toBe(false);
    expect(
      r.hits.find((h) => h.id === "chat:c0ffee00:dddd4444")?.title,
    ).toStartWith("cmd-P1-SS1-SH1-T1 assistant");
    expect(JSON.stringify(r)).not.toContain("z9Y8x7W6");
  });

  test("the team chat mailbox is searched as its own source", async () => {
    const s = setup();
    await appendEvent(
      s.root,
      {
        kind: "message.say",
        actor: "admiral",
        data: {
          from: "admiral",
          to: "first-mate",
          text: "the quokka build ships Friday",
        },
      },
      { mirrorDir: null },
    );
    const r = await search(s.root, "quokka", { sources: ["mailbox"] });
    expect(r.hits).toHaveLength(1);
    expect(r.hits[0]).toMatchObject({
      source: "mailbox",
      title: "team chat admiral -> first-mate",
    });
  });

  test("the Director's read-only tool finds the past-chat fact, and an answer citing its id counts that id", () => {
    const s = setup();
    const msgs = [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "fleetctl",
          arguments: {
            args: ["search", "zanzibar cutoff", "--source", "chat"],
          },
        },
      },
    ];
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env))
      if (v !== undefined && k !== "FLEETCTL_NO_PAST_CHATS") env[k] = v;
    const r = spawnSync(
      process.execPath,
      [
        join(import.meta.dir, "..", "src", "cli.ts"),
        "search",
        "mcp",
        "--root",
        s.root,
      ],
      {
        input: `${msgs.map((m) => JSON.stringify(m)).join("\n")}\n`,
        encoding: "utf8",
        env: {
          ...env,
          [READ_ONLY_ENV]: "1",
          FLEET_HOME: s.fleetHome,
          CLAUDE_CONFIG_DIR: join(s.projects, ".."),
        },
        timeout: 60_000,
      },
    );
    const answer = r.stdout
      .trim()
      .split("\n")
      .map(
        (l) =>
          JSON.parse(l) as {
            id: number;
            result: { content: { text: string }[] };
          },
      )
      .find((a) => a.id === 2);
    const toolText = answer?.result.content[0]?.text ?? "";
    expect(toolText).toContain(
      "[chat] chat:5e551011:aaaa1111  first-mate user",
    );
    expect(toolText).toContain(FACT);

    // Deep search counts an id only when a tool answer held it: the chat id passes, a made-up one does not.
    const stream = [
      { type: "system", subtype: "init", model: "claude-haiku-5-5" },
      {
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: "tu1",
              name: MCP_TOOL_ID,
              input: {
                args: ["search", "zanzibar cutoff", "--source", "chat"],
              },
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
              content: [{ type: "text", text: toolText }],
            },
          ],
        },
      },
      {
        type: "result",
        subtype: "success",
        is_error: false,
        result:
          "The zanzibar cutoff is 04:30 on Tuesdays [chat:5e551011:aaaa1111].\nIDS: chat:5e551011:aaaa1111, chat:deadbeef:00000000",
      },
    ].map((x) => JSON.stringify(x));
    const deep = parseDeepStream(stream);
    expect(deep.ids).toEqual(["chat:5e551011:aaaa1111"]);
    expect(deep.unverifiedIds).toEqual(["chat:deadbeef:00000000"]);
  });

  test("in a long message the hit shows the line holding the fact, not the message's opening", async () => {
    const s = setup();
    const long = [
      ...Array.from(
        { length: 20 },
        (_, i) =>
          `Filler line ${i} about the lobby and other services, ${"x".repeat(120)}.`,
      ),
      "- Lobby start: `python3 -u server/lobby/lobby.py --config server/lobby/config.public.json`, cwd `~/Code/GitHub/GambitFighters`.",
      ...Array.from(
        { length: 10 },
        (_, i) => `More filler ${i} about the lobby.`,
      ),
    ].join("\n");
    writeFileSync(
      join(
        s.projects,
        `${encodeProjectPath(s.root)}--fleet-home-first-mate`,
        "10000000-long.jsonl",
      ),
      transcriptLine("user", long, "ffff6666-0000", "10000000-long"),
    );
    const r = await search(s.root, "lobby start command folder", {
      home: s.home,
      env: { FLEET_HOME: s.fleetHome },
      sources: ["chat"],
      pastChats: { projectsDir: s.projects },
    });
    const hit = r.hits.find((h) => h.id === "chat:10000000:ffff6666");
    expect(hit?.text).toContain(
      "python3 -u server/lobby/lobby.py --config server/lobby/config.public.json",
    );
    expect(hit?.text).toContain("~/Code/GitHub/GambitFighters");
  });

  test("redactSecrets removes keys, bearer tokens and password assignments", () => {
    const t = redactSecrets(
      "Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123 and password=hunter2hunter2 ok",
    );
    expect(t).toBe("Authorization: [secret removed] and [secret removed] ok");
  });
});
