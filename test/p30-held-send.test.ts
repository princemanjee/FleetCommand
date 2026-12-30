// Task P30.SS2.SH5.T19: the one shared send that every automatic line goes through types nothing at a permission prompt,
// forced or not, and nothing of its own after a refused step. Made-up screens and session files only.
// Same command in PowerShell and zsh: bun test test/p30-held-send.test.ts
import { afterAll, describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AUTOMATIC_PREFIX } from "../src/herdr/held.ts";
import { createTerminalOps, type SendOptions } from "../src/herdr/terminal.ts";
import { typedFor } from "../src/inbox.ts";

const home = mkdtempSync(join(tmpdir(), "fc-held-"));
const savedHome = process.env.HOME;
process.env.HOME = home;
afterAll(() => {
  process.env.HOME = savedHome;
  rmSync(home, { recursive: true, force: true });
});

const BOX = ["", "──────────────────────", "❯ ", "──────────────────────"];
const screen = (...lines: string[]) => [...lines, ...BOX].join("\n");
const REFUSAL = "Denied by auto mode classifier · /feedback if incorrect";
const long = Array.from({ length: 45 }, (_, i) => `  point ${i + 1}`);

const HELD_SCREENS: Record<string, string> = {
  "a refusal": screen("⏺ Bash(made-up)", `  ⎿  ${REFUSAL}`),
  "a refusal above a 45-line answer": screen(
    "⏺ Bash(made-up)",
    `  ⎿  ${REFUSAL}`,
    "",
    "⏺ Here is why.",
    ...long,
  ),
  "a folded step": screen("⏺ Ran 1 shell command", `  ⎿  ${REFUSAL}`),
  "the notice with no result line": screen(
    "⏺ Ran 1 shell command",
    "• Blocked by auto mode: made-up reason",
  ),
};

const PROMPTS: Record<string, string> = {
  "Claude Code": " Do you want to proceed?\n ❯ 1. Yes\n   2. No",
  "a plan": " Would you like to proceed?\n ❯ 1. Yes, and auto mode\n   2. No",
  Codex:
    "  Would you like to run the following command?\n\n  $ made-up\n\n› 1. Yes, proceed (y)\n  2. No (esc)",
  Gemini:
    "│ Apply this change?          │\n│ ● 1. Allow once             │\n│   2. No, suggest changes    │",
};

const NOT_HELD: Record<string, string> = {
  "only idle": screen("⏺ Bash(ls)", "  ⎿  README.md"),
  "a grep that quotes a refusal": screen(
    "⏺ Bash(grep -r auto .)",
    "  ⎿  notes.md:3: the step was denied by auto mode",
  ),
  "a log that quotes one": screen(
    "⏺ Bash(cat watcher.log)",
    "  ⎿  01:08 agent t4: denied by auto mode classifier",
  ),
  "a refusal a person answered": screen(
    "⏺ Bash(made-up)",
    `  ⎿  ${REFUSAL}`,
    "",
    "❯ leave that folder, run the tests",
    "",
    "⏺ Running the tests.",
  ),
};

function core(
  shown: string | Error,
  terminal: {
    labels?: Record<string, string>;
    cwd?: string;
    status?: { state: string; kind?: string };
  } = {},
) {
  const sent: Array<{ text: string; force?: boolean }> = [];
  const client = {
    // biome-ignore lint/suspicious/noExplicitAny: test double for HcClient
    call: (async (method: string, params: any) => {
      if (method === "terminal.get") return { labels: {}, ...terminal };
      if (method === "terminal.read") {
        if (shown instanceof Error) throw shown;
        return { complete: true, how: "screen", text: shown };
      }
      if (method === "terminal.send") sent.push(params);
      return { turn: 1 };
    }) as never,
  };
  const send = (options: SendOptions) =>
    createTerminalOps(client).send("t1", "carry on", options);
  return { sent, send };
}

describe("a permission prompt", () => {
  for (const [whose, prompt] of Object.entries(PROMPTS))
    for (const guard of ["program", "person"] as const)
      test(`${whose}: nothing is typed, forced or not (${guard})`, async () => {
        const c = core(prompt);
        for (const force of [true, false])
          await expect(c.send({ guard, force })).rejects.toMatchObject({
            why: "permission",
          });
        expect(c.sent).toEqual([]);
      });
});

describe("after a refused step", () => {
  for (const [what, shown] of Object.entries(HELD_SCREENS))
    test(`${what}: no line of the program's, a person's passes`, async () => {
      const c = core(shown);
      await expect(
        c.send({ guard: "program", force: true }),
      ).rejects.toMatchObject({ why: "refused" });
      expect(c.sent).toEqual([]);
      await c.send({ guard: "person" });
      expect(c.sent.map((s) => s.text)).toEqual(["carry on"]);
    });

  for (const role of ["first-mate", "orchestrator"])
    test(`the ${role} still gets it, marked as automatic`, async () => {
      const c = core(HELD_SCREENS["a refusal"] as string, {
        labels: { "fleet.role": role },
      });
      await c.send({ guard: "program" });
      expect(c.sent.map((s) => s.text)).toEqual([
        `${AUTOMATIC_PREFIX}carry on`,
      ]);
    });
});

describe("what is no refusal", () => {
  for (const [what, shown] of Object.entries(NOT_HELD))
    test(`${what}: typed`, async () => {
      const c = core(shown);
      await c.send({ guard: "program" });
      expect(c.sent.map((s) => s.text)).toEqual(["carry on"]);
    });
});

describe("a screen that cannot be read", () => {
  for (const shown of ["", new Error("made-up: gone")])
    test(`${shown instanceof Error ? "failing" : "blank"}: nothing is typed`, async () => {
      const c = core(shown);
      await expect(c.send({ guard: "program" })).rejects.toMatchObject({
        why: "unreadable",
      });
      expect(c.sent).toEqual([]);
    });

  test("a send nobody marked (a person at a window) is as before", async () => {
    const c = core("");
    await c.send({});
    expect(c.sent).toHaveLength(1);
  });
});

describe("the session file, where the program keeps one", () => {
  let seq = 0;
  const session = (...entries: object[]) => {
    const cwd = `/made-up/berth-${seq++}`;
    const dir = join(
      home,
      ".claude",
      "projects",
      cwd.replace(/[^A-Za-z0-9]/g, "-"),
    );
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "s.jsonl"),
      entries.map((e) => JSON.stringify(e)).join("\n"),
    );
    return {
      cwd,
      labels: { "fleet.task": "T1", "fleet.class": "claude-code" },
    };
  };
  const step = (id: string) => ({
    type: "assistant",
    message: { id, content: [{ type: "tool_use" }] },
  });
  const result = (content: string, is_error = false) => ({
    type: "user",
    message: { content: [{ type: "tool_result", content, is_error }] },
  });
  const refused = result(
    "Permission for this action was denied by the Claude Code auto mode classifier. Reason: made up",
    true,
  );
  const said = (content: string) => ({ type: "user", message: { content } });
  const answer = {
    type: "assistant",
    message: { id: "a", content: [{ type: "text", text: "ok" }] },
  };
  const folded = screen("⏺ Ran 1 shell command");

  test("a refused step the screen does not show holds the line", async () => {
    const c = core(folded, session(step("1"), refused, answer));
    await expect(c.send({ guard: "program" })).rejects.toMatchObject({
      why: "refused",
    });
  });

  for (const [what, entries] of [
    ["a later step ran", [step("1"), refused, step("2"), result("README.md")]],
    [
      "a person typed and was answered",
      [step("1"), refused, said("leave it"), answer],
    ],
    [
      "a result only quotes a refusal",
      [step("1"), result("x.log: denied by auto mode")],
    ],
  ] as const)
    test(`${what}: typed, whatever old lines the screen shows`, async () => {
      const c = core(HELD_SCREENS["a refusal"] as string, session(...entries));
      await c.send({ guard: "program" });
      expect(c.sent).toHaveLength(1);
    });

  test("the program's own line and a notice do not lift it", async () => {
    const c = core(
      folded,
      session(
        step("1"),
        refused,
        said(`${AUTOMATIC_PREFIX}mail`),
        said("<task-notification>x</task-notification>"),
        answer,
      ),
    );
    await expect(c.send({ guard: "program" })).rejects.toMatchObject({
      why: "refused",
    });
  });
});

describe("an agent the core reports as blocked", () => {
  const menu = screen(" Which one?", " ❯ 1. Delete the old file", "   2. Keep");
  for (const kind of ["question", "permission", undefined])
    test(`${kind ?? "no kind said"}: nothing is typed, whatever the screen says`, async () => {
      const c = core(menu, { status: { state: "blocked", kind } });
      for (const guard of ["program", "person"] as const)
        await expect(c.send({ guard, force: true })).rejects.toMatchObject({
          why: "permission",
        });
      expect(c.sent).toEqual([]);
    });
});

test("only 'admiral:' and 'owner:' are a person", () => {
  const from = (who: string) => typedFor(`Message 0001 from the ${who}: x`);
  expect([from("admiral"), from("owner")]).toEqual(["person", "person"]);
  expect([from("admiral-P30"), from("owner-bot")]).toEqual([
    "program",
    "program",
  ]);
});

test("every automatic path marks its sends", () => {
  for (const file of [
    "quota-continue",
    "route-watch",
    "shield",
    "inbox",
    "watcher",
    "wake-queue",
    "standing-orchestrators",
    "director-workers",
    "supervisor",
    "teleport",
  ]) {
    const source = readFileSync(
      join(import.meta.dir, "..", "src", `${file}.ts`),
      "utf8",
    );
    const sends = source.split(/(?:ops|createTerminalOps\(\w+\))\s*\.send\(/);
    expect(sends.length, file).toBeGreaterThan(1);
    for (const after of sends.slice(1))
      expect(after.slice(0, 260), file).toMatch(/guard|sendNudgeOptions/);
  }
});
