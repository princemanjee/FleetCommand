// A stand-in Commander harness for budget-hold tests (plan task 108): reports OSC 7501 status
// to herdr-core like a real harness, sends periodic requests to a fake StarFleet Command while
// working, reports `budget_exceeded` through `fleetctl route refused`, stops immediately when
// interrupted by herdr-core (`esc` or `ctrl+c`), and resumes when sent a new message.
import { spawn } from "node:child_process";

const osc = (s) => process.stdout.write(`\x1b]7501;${s}\x07`);
const svcUrl = process.env.FAKE_SVC_URL;
const apiKey = process.env.FAKE_API_KEY;
const cliPath = process.env.FAKE_CLI;
const repo = process.env.FAKE_REPO;
const ship = process.env.FAKE_SHIP;
const agent = process.env.FAKE_AGENT_NAME || "cmd";

let working = false;
let timer = null;
let inFlight = false;
let reporting = false;
let lineBuf = "";

function stopWorking() {
  working = false;
  if (timer !== null) {
    clearInterval(timer);
    timer = null;
  }
  process.stdout.write(`[${agent}] paused\n`);
  osc("state=idle");
}

async function tick() {
  if (!working || inFlight || !svcUrl || !apiKey) return;
  inFlight = true;
  try {
    const res = await fetch(`${svcUrl}/v1/chat/completions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${apiKey}`,
        "x-agent": agent,
      },
      body: "{}",
    });
    const text = await res.text();
    process.stdout.write(`[${agent}] http ${res.status}\n`);
    if (
      res.status === 429 &&
      text.includes("budget_exceeded") &&
      cliPath &&
      !reporting
    ) {
      // Report the refusal asynchronously through the real CLI (so stdin stays live to receive
      // herdr-core's `terminal.interrupt`), while deliberately keeping the retry loop running
      // until interrupted so the test proves herdr-core's interrupt stops further requests.
      reporting = true;
      const child = spawn(
        process.execPath,
        [
          cliPath,
          "route",
          "refused",
          "--ship",
          ship,
          "--rank",
          "commander",
          "--root",
          repo,
          "--",
          text,
        ],
        {
          env: process.env,
          stdio: "ignore",
          windowsHide: true,
        },
      );
      child.on("exit", () => {
        reporting = false;
      });
      child.on("error", () => {
        reporting = false;
      });
    }
  } catch (e) {
    process.stdout.write(`[${agent}] err ${String(e)}\n`);
  } finally {
    inFlight = false;
  }
}

function startWorking(msg) {
  process.stdout.write(`[${agent}] got: ${msg}\n`);
  working = true;
  osc("state=working");
  if (timer !== null) clearInterval(timer);
  void tick();
  timer = setInterval(() => {
    void tick();
  }, 150);
}

process.stdout.write(`[${agent}] ready\n`);
osc("state=idle");

if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  // herdr-core `terminal.interrupt` sends bare Esc to OSC-7501 programs, or Ctrl-C otherwise.
  if (chunk.includes("\x03") || chunk === "\x1b") {
    lineBuf = "";
    stopWorking();
    return;
  }
  // Strip CSI escape sequences (e.g. bracketed paste markers) before line-buffering input.
  // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping terminal CSI sequences
  const clean = chunk.replace(/\x1b\[[0-9;?]*[a-zA-Z~]/g, "");
  // If a bare Esc was batched with other bytes, treat it as an interrupt too.
  if (clean.includes("\x1b")) {
    lineBuf = "";
    stopWorking();
    return;
  }
  lineBuf += clean;
  for (;;) {
    const idx = lineBuf.search(/[\r\n]/);
    if (idx < 0) break;
    const line = lineBuf.slice(0, idx).trim();
    lineBuf = lineBuf.slice(idx + 1);
    if (line !== "") startWorking(line);
  }
});

setInterval(() => {}, 1000);
