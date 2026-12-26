// Task P30.SS1.SH1.T96: whether an agent runs in a terminal, asked before the owner's words are typed there. On 25 Dec 2026
// three of them went into the PowerShell that stood where the First Mate had been.
import { describe, expect, test } from "bun:test";
import { agentHere, ONLY_A_SHELL, onlyShellIn } from "../src/agent-here.ts";
import type { HcClient } from "../src/herdr/client.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { chatNudgeText, findFirstMateTerminal } from "../src/supervisor.ts";

const PWSH = ["C:\\Program Files\\PowerShell\\7\\pwsh.exe", "-NoExit"];
/** A First Mate started by hand inside PowerShell: the core names the shell, whatever runs in it. */
const inShell = (over: Partial<Terminal> = {}): Terminal =>
  ({
    address: "t7",
    argv: PWSH,
    foreground: { argv: PWSH, cwd: "W:/x", name: "pwsh.exe", pid: 7 },
    labels: { "fleet.role": "first-mate", "fleet.class": "claude-code" },
    name: "first-mate",
    pid: 7,
    state: "live",
    status: { state: "done" },
    ...over,
  }) as Terminal;
const core = (...looks: Terminal[]) =>
  ({
    call: async () => (looks.length > 1 ? looks.shift() : looks[0]),
  }) as unknown as Pick<HcClient, "call">;
const ask = (t: Terminal, children: () => string[] | undefined) =>
  agentHere(core(t), "t7", { children, settleMs: 1 });

describe("whether an agent runs in a terminal", () => {
  test("a shell the core put in a lost agent's place: no", async () => {
    expect(await ask(inShell({ status: null }), () => [])).toEqual({
      here: false,
      why: ONLY_A_SHELL,
    });
  });

  test("a shell in which the agent has ended still says done: no", async () => {
    expect(await ask(inShell(), () => [])).toEqual({
      here: false,
      why: ONLY_A_SHELL,
    });
    expect((await ask(inShell(), () => ["conhost.exe"])).here).toBe(false);
  });

  test("the agent runs in the shell: yes", async () => {
    expect(await ask(inShell(), () => ["claude.exe"])).toEqual({ here: true });
  });

  test("a helper of the shell's prompt that is gone a moment later is no agent", async () => {
    const seen = [["oh-my-posh.exe"], []];
    expect((await ask(inShell(), () => seen.shift())).here).toBe(false);
  });

  test("where the system cannot tell, the answer is no", async () => {
    expect(await ask(inShell(), () => undefined)).toMatchObject({
      here: false,
      why: expect.stringContaining("cannot be told"),
    });
  });

  test("the agent is the terminal's own program: yes once it says what it does, no while it starts", async () => {
    const own = { argv: ["claude"], foreground: null };
    expect(await ask(inShell(own), () => [])).toEqual({ here: true });
    expect(await ask(inShell({ ...own, status: null }), () => [])).toEqual({
      here: false,
      why: "it is still starting",
    });
    expect((await ask(inShell({ state: "finished" }), () => [])).here).toBe(
      false,
    );
  });
});

describe("what may be closed, and what the watcher types into", () => {
  test("only a shell that surely holds no program counts as one", () => {
    expect(onlyShellIn(inShell(), () => [])).toBe(true);
    expect(onlyShellIn(inShell(), () => ["claude.exe"])).toBe(false);
    expect(onlyShellIn(inShell(), () => undefined)).toBe(false);
    // Another machine's processes cannot be seen from here.
    expect(onlyShellIn(inShell({ address: "rog/t7" }), () => [])).toBe(false);
  });

  test("the watcher finds no First Mate in a shell where it has ended", () => {
    // A process id no process has: the real process list is asked.
    const gone = inShell({
      pid: 2 ** 30,
      foreground: null,
    } as Partial<Terminal>);
    expect(findFirstMateTerminal([gone], "first-mate")).toBeUndefined();
  });
});

describe("the team messages written while the First Mate was away", () => {
  const to = { dockName: "D", dockPath: "/r", agent: "first-mate" };
  test("are all said, in order", () => {
    const line = chatNudgeText({
      ...to,
      why: "lead",
      text: ["one", "two", "three"],
    });
    expect(line).toContain('"one" and then "two" and then "three"');
  });
  test("are said beside a direct one, which only its inbox lists", () => {
    const line = chatNudgeText({ ...to, why: "direct", text: ["one"] });
    expect(line).toContain("mailbox inbox first-mate --unread");
    expect(line).toContain('"one"');
  });
});
