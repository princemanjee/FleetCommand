// Inbox delivery to an agent whose prompt holds Claude Code's own suggested line (task P30.SS1.SH1.T39).
// The plain screen shows a suggestion and a typed draft alike; only the painted screen tells them apart (a
// suggestion is dim). A suggestion counts as an empty prompt, a draft never does, and an MCP task left running
// counts as background work like a shell. The last part runs on a private herdr-core with stand-in screens.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commission } from "../src/commission.ts";
import { repoName } from "../src/fleet-home.ts";
import { createHcClient } from "../src/herdr/client.ts";
import { readPaint } from "../src/herdr/paint.ts";
import { createTerminalOps } from "../src/herdr/terminal.ts";
import {
  type InboxCore,
  inboxPass,
  inboxView,
  newInboxTracker,
  runInboxCommand,
  sendInbox,
} from "../src/inbox.ts";
import {
  promptHolds,
  screenWaitsOnlyOnShell,
  withoutPromptText,
} from "../src/prompt-idle.ts";
import { screenShowsWork } from "../src/stale.ts";
import { buildHandoffText } from "../src/supervisor.ts";
import { findHc, startPrivateCore } from "./private-core.ts";

setDefaultTimeout(60_000);

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-t39-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

let n = 0;
function sampleRepo(): string {
  const dir = join(base, `repo${n++}`);
  mkdirSync(dir);
  const r = spawnSync("git", ["init", "-q"], { cwd: dir, encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
  commission(dir, { fleetHome: join(base, "fleet-home") });
  return dir;
}

const RULE = "─".repeat(80);
const NBSP = "\u00a0";
/** The painted end of a Claude Code screen, as herdr-core sent it for t2t1 (24 Dec 2026); `input` is the prompt's. */
const paintOf = (input: string, work = "1 MCP task") =>
  [
    "\x1b[H\x1b[2J  I'll rerun e2e, correct the docs and report done.",
    "",
    `\x1b[0m\x1b[38;2;168;168;168m✻ Brewed for 2m 50s · done 11:20 PM · ${work} still running\x1b[0m`,
    "",
    `\x1b[0m\x1b[38;2;136;136;136m${RULE}\x1b[0m`,
    `❯${NBSP}${input}`,
    `\x1b[0m\x1b[38;2;136;136;136m${RULE}\x1b[0m`,
    `  \x1b[0m\x1b[38;2;255;193;7m⏵⏵ auto mode on \x1b[0m\x1b[38;2;168;168;168m· \x1b[0m\x1b[38;2;0;204;204m${work} \x1b[0m\x1b[38;2;168;168;168m· ↓ to manage\x1b[0m\x1b[>4;2m\x1b[117;3H\x1b[0m\x1b[=5;1u\x1b]2;Mac: prove it\x1b\\`,
  ].join("\r\n");
/** What terminal.read gives for a painted screen: its text with no styling. */
const plainOf = (paint: string) =>
  paint
    // biome-ignore lint/suspicious/noControlCharactersInRegex: escape sequences are what is removed
    .replace(/\x1b\][^\x1b]*\x1b\\|\x1b\[[0-9;:?<=>!]*[A-Za-z]/g, "")
    .replaceAll("\r\n", "\n");

const LINE = "I pressed Allow, rerun e2e";
const SUGGESTED = paintOf(`\x1b[0m\x1b[2m${LINE}\x1b[0m`);
const TYPED = paintOf(LINE);
const EMPTY = paintOf("");
const holds = (paint: string) => promptHolds(plainOf(paint), paint);

describe("what the prompt holds", () => {
  test("a dim line is a suggestion, the same line undimmed is typed", () => {
    expect(plainOf(SUGGESTED)).toBe(plainOf(TYPED));
    expect(holds(SUGGESTED)).toBe("suggestion");
    expect(holds(TYPED)).toBe("typed");
    expect(holds(EMPTY)).toBe("nothing");
    expect(promptHolds("no prompt here")).toBe("no prompt");
  });

  test("a suggestion under the cursor (first letter inverse) is still one; a single typed letter is not", () => {
    expect(
      holds(
        paintOf("\x1b[7mI\x1b[27m\x1b[2m pressed Allow, rerun e2e\x1b[22m"),
      ),
    ).toBe("suggestion");
    expect(holds(paintOf("\x1b[7mI\x1b[27m"))).toBe("typed");
    expect(holds(paintOf("\x1b[7mI\x1b[27m pressed Allow"))).toBe("typed");
  });

  test("a program on the alternate screen is painted after the main screen under it", () => {
    const alt = (paint: string) =>
      `\x1b[H\x1b[2J$ claude\x1b[1;1H\x1b[0m\x1b]2;Claude Code\x1b\\\x1b[?1049h\x1b[!p\x1b[H${paint}`;
    expect(promptHolds(plainOf(SUGGESTED), alt(SUGGESTED))).toBe("suggestion");
    expect(promptHolds(plainOf(TYPED), alt(TYPED))).toBe("typed");
  });

  test("typed text with a dim completion after it, or in a colour whose code holds a 2, is typed", () => {
    expect(holds(paintOf("/com\x1b[2mpact\x1b[22m"))).toBe("typed");
    expect(holds(paintOf("\x1b[38;2;177;185;249m/compact\x1b[0m"))).toBe(
      "typed",
    );
    expect(holds(paintOf("\x1b[38;5;2mgo\x1b[0m"))).toBe("typed");
    expect(holds(paintOf("\x1b[2mold\x1b[22m new"))).toBe("typed");
  });

  test("every line of a draft counts, also when its first line is blank", () => {
    expect(holds(paintOf("\r\n  second line"))).toBe("typed");
    expect(holds(paintOf("\x1b[2mdim\x1b[22m\r\n  second line"))).toBe("typed");
    expect(
      holds(paintOf("\x1b[2ma long suggestion that\r\n  wraps\x1b[22m")),
    ).toBe("suggestion");
  });

  test("without the painted screen, or with one that differs from the plain one, it is unknown", () => {
    expect(promptHolds(plainOf(SUGGESTED))).toBe("unknown");
    expect(
      promptHolds(plainOf(SUGGESTED), paintOf("\x1b[2mother words\x1b[0m")),
    ).toBe("unknown");
    expect(promptHolds(plainOf(SUGGESTED), "")).toBe("unknown");
  });
});

describe("at the prompt behind background work", () => {
  test("a suggestion counts as empty, typed or unknown text does not", () => {
    expect(screenWaitsOnlyOnShell(plainOf(SUGGESTED), SUGGESTED)).toBe(true);
    expect(screenWaitsOnlyOnShell(plainOf(EMPTY))).toBe(true);
    expect(screenWaitsOnlyOnShell(plainOf(TYPED), TYPED)).toBe(false);
    expect(screenWaitsOnlyOnShell(plainOf(SUGGESTED))).toBe(false);
  });

  test("an MCP task left running is background work, for delivery and for the stale check", () => {
    const footer = `${RULE}\n❯ \n${RULE}\n  ⏵⏵ auto mode on · 1 MCP task · ↓ to manage`;
    expect(screenWaitsOnlyOnShell(footer)).toBe(true);
    expect(
      screenWaitsOnlyOnShell(footer.replace("1 MCP task", "2 MCP tasks")),
    ).toBe(true);
    expect(screenShowsWork(plainOf(SUGGESTED))).toBe(true);
    expect(screenWaitsOnlyOnShell(`${footer}\n  esc to interrupt`)).toBe(false);
  });
});

describe("a suggestion is never passed on as somebody's words", () => {
  test("the handoff text of a restarted agent leaves out what stands unsent in the prompt", () => {
    const cut = withoutPromptText(plainOf(SUGGESTED));
    expect(cut).not.toContain(LINE);
    expect(cut).toContain("report done");
    expect(cut).toContain("1 MCP task");
    expect(buildHandoffText(plainOf(SUGGESTED))).not.toContain(LINE);
    expect(withoutPromptText("plain words\n❯ said before")).toBe(
      "plain words\n❯ said before",
    );
  });
});

const terminal = (state: string) =>
  ({ address: "t1", state: "running", status: { state }, labels: {} }) as never;

async function passes(state: string, paint: string, times: number) {
  const repo = sampleRepo();
  await sendInbox(repo, "7", "steer left");
  const typed: string[] = [];
  const tracker = newInboxTracker();
  let held = false;
  for (let i = 0; i < times; i++) {
    const r = await inboxPass(
      repo,
      "7",
      terminal(state),
      async (_a, text) => {
        typed.push(text);
      },
      tracker,
      {
        readScreen: async () => plainOf(paint),
        readPaint: async () => paint,
      },
    );
    held = r.held === true;
  }
  return { typed, held, state: inboxView(repo, "7")[0]?.state };
}

describe("the watcher's pass", () => {
  test("delivers at a suggestion on the second look, and holds at typed text", async () => {
    expect((await passes("working", SUGGESTED, 1)).typed).toEqual([]);
    const two = await passes("working", SUGGESTED, 2);
    expect(two.typed).toHaveLength(1);
    expect(two.typed[0]).toContain("steer left");
    expect(two.typed[0]).not.toContain(LINE);
    expect(await passes("working", TYPED, 4)).toEqual({
      typed: [],
      held: true,
      state: "accepted",
    });
  });

  test("an idle agent with typed text is held too; with a suggestion it is not", async () => {
    expect(await passes("idle", TYPED, 2)).toEqual({
      typed: [],
      held: true,
      state: "accepted",
    });
    expect((await passes("idle", SUGGESTED, 1)).typed).toHaveLength(1);
  });
});

/** A stand-in core with one agent for task 42 in `state` showing `paint`. */
function standInCore(repo: string, paint: string, state = "working") {
  const calls: string[] = [];
  const texts: string[] = [];
  return {
    calls,
    texts,
    core: async (): Promise<InboxCore> => ({
      client: {
        call: async (method: string, params: Record<string, unknown>) => {
          calls.push(method);
          if (method === "terminal.list")
            return {
              terminals: [
                {
                  address: "t9",
                  state: "running",
                  status: { state },
                  labels: {
                    "fleet.task": "42",
                    "fleet.spacedock": repoName(repo),
                    "fleet.role": "commander",
                  },
                },
              ],
            };
          if (method === "terminal.read")
            return { complete: true, how: "screen", text: plainOf(paint) };
          if (method === "terminal.send") {
            texts.push(String(params.text));
            return { started: true };
          }
          throw new Error(`unexpected ${method}`);
        },
      } as unknown as InboxCore["client"],
      paint: async () => paint,
      close: () => {},
    }),
  };
}

async function cli(
  repo: string,
  core: () => Promise<InboxCore>,
  ...args: string[]
) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runInboxCommand([...args, "--root", repo], {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    core,
  });
  return { code, out, err };
}

describe("--now and inbox now", () => {
  test("both deliver at once at a suggestion, with no stop key", async () => {
    const repo = sampleRepo();
    const c = standInCore(repo, SUGGESTED);
    const r = await cli(repo, c.core, "send", "42", "stop that", "--now");
    expect(r.out).toEqual(["sent 0001; told the agent in t9"]);
    const again = sampleRepo();
    await sendInbox(again, "42", "stop that");
    const c2 = standInCore(again, SUGGESTED);
    expect((await cli(again, c2.core, "now", "42", "1")).out).toEqual([
      "delivered 0001 now",
    ]);
    expect([...c.texts, ...c2.texts]).toHaveLength(2);
    expect([...c.calls, ...c2.calls]).not.toContain("terminal.interrupt");
  });

  test("neither types over or sends typed text, working or idle, and both say so", async () => {
    for (const state of ["working", "idle"]) {
      const repo = sampleRepo();
      const c = standInCore(repo, TYPED, state);
      const sent = await cli(repo, c.core, "send", "42", "stop that", "--now");
      expect(sent.code).toBe(0);
      expect(sent.out[0]).toContain("typed at its prompt");
      const now = await cli(repo, c.core, "now", "42", "1");
      expect(now.code).toBe(1);
      expect(now.err[0]).toContain("typed at its prompt");
      expect(c.texts).toEqual([]);
      expect(c.calls).not.toContain("terminal.interrupt");
      expect(inboxView(repo, "42")[0]?.state).toBe("accepted");
    }
  });

  test("typed text is named as the reason also while an earlier message is not completed", async () => {
    const repo = sampleRepo();
    const first = standInCore(repo, SUGGESTED, "idle");
    await cli(repo, first.core, "send", "42", "one");
    const c = standInCore(repo, TYPED, "idle");
    const r = await cli(repo, c.core, "send", "42", "two", "--now");
    expect(r.out[0]).toContain("typed at its prompt");
    expect(c.texts).toEqual([]);
  });
});

const hc = findHc();
describe.skipIf(hc === undefined || process.platform === "win32")(
  "on a private herdr-core with stand-in screens",
  () => {
    test("suggested text is delivered, typed text is held, --now is delivered at once", async () => {
      const core = startPrivateCore(hc as string);
      try {
        const session = await core.connect();
        const client = createHcClient(session);
        await client.hello();
        const ops = createTerminalOps(client);
        const repo = sampleRepo();
        const open = async (): Promise<InboxCore> => {
          const s = await core.connect();
          return {
            client: createHcClient(s),
            paint: (address) => readPaint(address, { env: core.env }),
            close: () => s.close(),
          };
        };
        // The stand-in paints one screen, reports `working` as Claude Code does, and echoes what it is sent.
        const start = async (task: string, input: string, before = "") => {
          const screen = paintOf(input, "1 shell")
            .replace("\x1b[117;3H", "")
            .replace("\x1b[H\x1b[2J", "");
          const r = await client.call("terminal.run", {
            argv: [
              "sh",
              "-c",
              'printf "%s" "$1"; printf "\\033]7501;state=working:app=claude-code\\033\\\\"; stty -echo; IFS= read -r l; printf "\\r\\nGOT %s\\r\\n" "$l"; sleep 60',
              "sh",
              before + screen,
            ],
            cwd: repo,
            labels: {
              "fleet.task": task,
              "fleet.spacedock": repoName(repo),
              "fleet.role": "commander",
            },
          });
          for (let i = 0; i < 100; i++) {
            const t = await client.call("terminal.get", {
              terminal: r.address,
            });
            if (t.status?.state === "working") return t;
            await Bun.sleep(50);
          }
          throw new Error("the stand-in never reported working");
        };
        const dim = `\x1b[0m\x1b[2m${LINE}\x1b[0m`;
        const watch = async (
          task: string,
          t: Awaited<ReturnType<typeof start>>,
        ) => {
          const tracker = newInboxTracker();
          for (let i = 0; i < 2; i++)
            await inboxPass(
              repo,
              task,
              t,
              async (address, text) => {
                await ops.send(address, text);
              },
              tracker,
              {
                readScreen: async (a) => (await ops.read(a)).text,
                readPaint: (a) => readPaint(a, { env: core.env }),
              },
            );
          return inboxView(repo, task)[0]?.state;
        };

        const suggested = await start("1", dim);
        await sendInbox(repo, "1", "steer left");
        expect(await watch("1", suggested)).toBe("delivered");
        await Bun.sleep(300);
        const after = (await ops.read(suggested.address)).text;
        expect(after).toContain("GOT ");
        expect(after).toContain("steer left");
        expect(after.slice(after.indexOf("GOT "))).not.toContain(LINE);

        // Claude Code may run on the alternate screen, which the core paints after the main one.
        const alt = await start("4", dim, "\x1b[?1049h\x1b[H");
        await sendInbox(repo, "4", "steer left");
        expect(await watch("4", alt)).toBe("delivered");

        const typed = await start("2", LINE);
        await sendInbox(repo, "2", "steer left");
        expect(await watch("2", typed)).toBe("accepted");
        expect((await ops.read(typed.address)).text).not.toContain("GOT ");

        const now = await start("3", dim);
        const r = await cli(repo, open, "send", "3", "stop that", "--now");
        expect(r.out).toEqual([`sent 0001; told the agent in ${now.address}`]);
        session.close();
      } finally {
        core.stop();
      }
    });
  },
);
