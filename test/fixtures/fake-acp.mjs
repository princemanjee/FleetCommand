// A stand-in for an agent program that speaks ACP on stdio (task P20.SS1.SH1.T1), so the ACP
// host is tested without a model. JSON-RPC 2.0, one message per line.
//   --flavour normal      text comes as new parts, then the prompt is answered (default)
//   --flavour empty       the prompt is answered first; its text comes 300 ms later (Kimi, OpenClaw)
//   --flavour cumulative  each text chunk carries the whole message so far (Agent Zero)
//   --flavour gateway     refuses to start unless its gateway runs (OpenClaw)
//   --no-load             says it cannot load sessions (no loadSession)
//   gateway status|start  the gateway: status exits 0 when it runs, start makes it run
// What it answers: "fake answer: <the prompt's first line>"; "say hello" gets "hello from the fake
// ACP program"; a prompt holding "slowly" sends a first part and then waits until it is cancelled
// (or 30 s); "ask permission" asks for permission and says what it was told.
// FAKE_ACP_LOG names a file that gets every line it was sent. FAKE_ACP_GATEWAY names the file
// that stands for the running gateway (default: one in the temp folder).
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
const gatewayFile =
  process.env.FAKE_ACP_GATEWAY ?? join(tmpdir(), "fleet-fake-acp-gateway");

if (args[0] === "gateway") {
  if (args[1] === "start") {
    setTimeout(() => {
      writeFileSync(gatewayFile, String(process.pid));
      process.exit(0);
    }, 300);
  } else process.exit(existsSync(gatewayFile) ? 0 : 1);
} else {
  const flavour = args.includes("--flavour")
    ? args[args.indexOf("--flavour") + 1]
    : "normal";
  const canLoad = !args.includes("--no-load");
  const send = (msg) =>
    process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);
  const update = (sessionId, u) =>
    send({ method: "session/update", params: { sessionId, update: u } });
  const text = (sessionId, t, messageId) =>
    update(sessionId, {
      sessionUpdate: "agent_message_chunk",
      ...(messageId === undefined ? {} : { messageId }),
      content: { type: "text", text: t },
    });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let nextId = 1000;
  const waiting = new Map();
  const cancelled = new Set();
  let sessions = 0;

  const ask = (method, params) =>
    new Promise((resolve) => {
      const id = nextId++;
      waiting.set(id, resolve);
      send({ id, method, params });
    });

  /** Sends `answer` in three parts, as new parts or whole-so-far by flavour. */
  const sendText = async (sessionId, answer) => {
    const cut = [
      Math.ceil(answer.length / 3),
      Math.ceil((2 * answer.length) / 3),
      answer.length,
    ];
    let from = 0;
    for (const to of cut) {
      if (flavour === "cumulative") text(sessionId, answer.slice(0, to), "m1");
      else text(sessionId, answer.slice(from, to));
      from = to;
      await sleep(20);
    }
  };

  const prompt = async (id, p) => {
    const sid = p.sessionId;
    const said = (p.prompt ?? [])
      .filter((b) => b.type === "text")
      .map((b) => b.text)
      .join("\n");
    const first = said.split("\n").find((l) => l.trim() !== "") ?? "";
    if (said.includes("slowly")) {
      text(sid, "working slowly...");
      for (let i = 0; i < 300 && !cancelled.has(sid); i++) await sleep(100);
      const was = cancelled.delete(sid);
      send({ id, result: { stopReason: was ? "cancelled" : "end_turn" } });
      return;
    }
    if (said.includes("ask permission")) {
      const r = await ask("session/request_permission", {
        sessionId: sid,
        toolCall: { toolCallId: "t1", title: "Run the tests" },
        options: [
          { optionId: "allow", name: "Allow once", kind: "allow_once" },
          { optionId: "deny", name: "Deny", kind: "reject_once" },
        ],
      });
      await sendText(sid, `permission outcome: ${r?.outcome?.outcome}`);
      send({ id, result: { stopReason: "end_turn" } });
      return;
    }
    const answer = said.includes("say hello")
      ? "hello from the fake ACP program"
      : `fake answer: ${first.slice(0, 80)}`;
    update(sid, {
      sessionUpdate: "tool_call",
      toolCallId: `tc${id}`,
      title: "Read the brief",
      status: "completed",
    });
    if (flavour === "empty") {
      send({ id, result: { stopReason: "end_turn" } });
      await sleep(300);
      await sendText(sid, answer);
      return;
    }
    await sendText(sid, answer);
    send({ id, result: { stopReason: "end_turn" } });
  };

  const handle = async (msg) => {
    if (msg.method === undefined) {
      waiting.get(msg.id)?.(msg.result);
      waiting.delete(msg.id);
      return;
    }
    const p = msg.params ?? {};
    switch (msg.method) {
      case "initialize":
        if (flavour === "gateway" && !existsSync(gatewayFile)) {
          process.stderr.write("fake-acp: the gateway is not running\n");
          process.exit(1);
        }
        send({
          id: msg.id,
          result: {
            protocolVersion: 1,
            agentCapabilities: { loadSession: canLoad },
            agentInfo: { name: "fake-acp", version: "1.0.0" },
            authMethods: [],
          },
        });
        return;
      case "session/new":
        sessions++;
        send({
          id: msg.id,
          result: { sessionId: `fake-session-${process.pid}-${sessions}` },
        });
        return;
      case "session/load":
        // The history comes back as updates before the answer, as ACP says.
        text(p.sessionId, "old text from before the stop");
        send({ id: msg.id, result: {} });
        return;
      case "session/prompt":
        await prompt(msg.id, p);
        return;
      case "session/cancel":
        cancelled.add(p.sessionId);
        return;
      default:
        if (msg.id !== undefined)
          send({
            id: msg.id,
            error: { code: -32601, message: `${msg.method} not offered` },
          });
    }
  };

  let buf = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (d) => {
    buf += d;
    let nl = buf.indexOf("\n");
    while (nl !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      nl = buf.indexOf("\n");
      if (line === "") continue;
      if (process.env.FAKE_ACP_LOG)
        appendFileSync(process.env.FAKE_ACP_LOG, `${line}\n`);
      void handle(JSON.parse(line));
    }
  });
  process.stdin.on("end", () => process.exit(0));
}
