// A stand-in First Mate or Orchestrator for dev/p30-sh4-t7-chat-window.ts (task P30.SS2.SH4.T7). It does what the chat
// sees of Claude Code: it draws a prompt, tool headings and answers, writes the same transcript lines, takes a line that
// comes in the middle of a turn as a queued one, and at the end of a turn runs the Stop hooks of its own folder's
// .claude/settings.json, as they are there.
//   bun p30-sh4-t7-fake-agent.ts <name> <transcript> <fleet home> <bin folder>
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

const [name, transcript, home, bin] = process.argv.slice(2) as string[] as [
  string,
  string,
  string,
  string,
];
const bullet = process.platform === "darwin" ? "⏺" : "●";
const state = (s: string) => process.stdout.write(`\x1b]7501;state=${s}\x07`);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
let n = 0;
const put = (o: Record<string, unknown>) =>
  appendFileSync(
    transcript,
    `${JSON.stringify({ uuid: `${name}-${process.pid}-${++n}`, timestamp: new Date().toISOString(), isSidechain: false, ...o })}\n`,
  );
const words = (text: string) => {
  process.stdout.write(`${bullet} ${text}\n\n`);
  put({
    type: "assistant",
    message: { role: "assistant", content: [{ type: "text", text }] },
  });
};
const tool = () => {
  // The heading alone, as Claude Code draws it while the tool runs.
  process.stdout.write(`${bullet} Read\n\n`);
  put({
    type: "assistant",
    message: {
      role: "assistant",
      content: [{ type: "tool_use", id: "t", name: "Read", input: {} }],
    },
  });
  put({
    type: "user",
    message: {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "t", content: "ok" }],
    },
  });
};
/** Runs the folder's hooks for `event`; true when one of them carries the turn on. */
const hooks = (event: string, more: Record<string, unknown> = {}) => {
  const file = join(process.cwd(), ".claude", "settings.json");
  if (!existsSync(file)) return;
  const all = JSON.parse(readFileSync(file, "utf8")).hooks?.[event] ?? [];
  for (const h of all.flatMap(
    (g: { hooks?: { command: string }[] }) => g.hooks ?? [],
  ))
    spawnSync(h.command, {
      shell: true,
      cwd: process.cwd(),
      windowsHide: true,
      env: {
        ...process.env,
        FLEET_HOME: home,
        PATH: `${bin}${process.platform === "win32" ? ";" : ":"}${process.env.PATH}`,
      },
      input: JSON.stringify({
        session_id: name,
        transcript_path: transcript,
        hook_event_name: event,
        cwd: process.cwd(),
        ...more,
      }),
    });
};

// The chat types two lines (the screen line, then the words); a line typed by hand is one.
const inbox: string[] = [];
let screen: string | null = null;
let working = false;
/** Its next answer, when one is written out for it (the window's step `answer`, task P30.SS2.SH4.T10). */
const written = join(process.cwd(), "next-answer.md");
const answerTo = (line: string) => {
  if (existsSync(written)) {
    const text = readFileSync(written, "utf8").replace(/\r\n/g, "\n").trim();
    rmSync(written);
    return text;
  }
  return `${name === "orchestrator" ? "Orchestrator" : "First Mate"} answer to: ${line.split("\n").at(-1)}`;
};
const queue: string[] = [];
const got = (line: string) => {
  if (working) {
    queue.push(line);
    return;
  }
  inbox.push(line);
  void turn();
};
async function turn() {
  if (working) return;
  working = true;
  for (let line = inbox.shift(); line !== undefined; line = inbox.shift()) {
    state("working");
    process.stdout.write(`❯ ${line.replace("\n", "\n  ")}\n\n`);
    put({
      type: "user",
      origin: { kind: "human" },
      promptSource: "typed",
      message: { role: "user", content: line },
    });
    hooks("UserPromptSubmit", { prompt: line });
    // A line that says "long" keeps it at work for a while, so another can come in the middle.
    const long = /\blong\b/.test(line);
    for (let i = 0; i < (long ? 24 : 4); i++) {
      await wait(500);
      if (i % 4 === 1) tool();
      for (let q = queue.shift(); q !== undefined; q = queue.shift()) {
        process.stdout.write(`❯ ${q.replace("\n", "\n  ")}\n\n`);
        put({
          type: "attachment",
          attachment: {
            type: "queued_command",
            prompt: q,
            commandMode: "prompt",
            origin: { kind: "human" },
          },
        });
        line = q;
        tool();
        await wait(1500);
      }
    }
    words(answerTo(line));
    state("done");
    process.stdout.write("❯ \n");
    hooks("Stop");
  }
  working = false;
  if (queue.length) {
    inbox.push(...queue.splice(0));
    void turn();
  }
}
process.stdout.write(`The stand-in ${name} runs.\n❯ \n`);
state("done");
for await (const raw of createInterface({ input: process.stdin })) {
  const line = raw.replace(/\r$/, "").trim();
  if (line === "") continue;
  // A console may join the two pasted lines into one.
  const both = /^(\[Screen: [^\]]*\])\s*(\S.*)$/.exec(line);
  if (both) {
    got(`${both[1]}\n${both[2]}`);
    continue;
  }
  if (screen === null && /^\[Screen: /.test(line)) {
    screen = line;
    continue;
  }
  got(screen === null ? line : `${screen}\n${line}`);
  screen = null;
}
