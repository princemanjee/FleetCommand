// A fake herdr-core for the Linux smoke test (plan task 117). The distribution has no `hc`, so
// this stands in for the core: a JSON-RPC server on one Unix socket (or Windows pipe) path, one
// message per line, that keeps terminals in memory. It implements only what `fleetctl dispatch`
// and `fleetctl teardown` call: hello, terminal.run, get, list, read, send, keys, label, kill
// and rm. It runs NO program: a terminal it makes is a record that reports `idle` at once. So
// it proves fleetctl's side of dispatch and teardown on Linux, never a real terminal.
// Plain node:net and node:fs, so any node runs it. Usage: node fake-core.mjs <socket path>.
// It stops when its standard input ends, or after ten minutes.
import { unlinkSync } from "node:fs";
import net from "node:net";

const path = process.argv[2] || process.env.FAKE_CORE_PATH;
if (!path) {
  console.error(
    "usage: node fake-core.mjs <socket path> (or set FAKE_CORE_PATH)",
  );
  process.exit(2);
}

/** @type {Map<string, any>} */
const terminals = new Map();
let next = 1;

const fail = (kind, message) => ({
  error: { code: -32000, message, data: { kind } },
});

function find(ref) {
  for (const t of terminals.values())
    if (t.address === ref || t.name === ref) return t;
  return undefined;
}

function matches(t, labels) {
  return Object.entries(labels ?? {}).every(([k, v]) => t.labels[k] === v);
}

function handle(method, p) {
  if (method === "hello")
    return {
      result: {
        core: { id: "fake-core", name: "fake-core" },
        features: [],
        framed: false,
        generation: 1,
        methods: [],
        version: "fake",
      },
    };
  if (method === "terminal.run") {
    const address = `t${next++}`;
    const t = {
      address,
      argv: p.argv,
      cols: 80,
      rows: 24,
      created_ms: Date.now(),
      cwd: p.cwd ?? "/",
      labels: { ...(p.labels ?? {}) },
      name: p.name ?? null,
      parent: p.parent ?? null,
      screen: "exact",
      state: "live",
      status: { state: "idle" },
      status_ms: Date.now(),
      turn: 0,
      sent: [],
    };
    terminals.set(address, t);
    return { result: t };
  }
  if (method === "terminal.list") {
    const all = [...terminals.values()].filter(
      (t) => (p.all === true || t.state === "live") && matches(t, p.labels),
    );
    return { result: { terminals: all } };
  }
  const t = p.terminal === undefined ? undefined : find(p.terminal);
  if (method.startsWith("terminal.") && t === undefined)
    return fail("not_found", `no terminal ${p.terminal}`);
  switch (method) {
    case "terminal.get":
      return { result: t };
    case "terminal.read":
      return { result: { complete: true, how: "screen", text: "" } };
    case "terminal.send":
      t.sent.push(p.text);
      return { result: { started: null, status: "idle", turn: t.turn } };
    case "terminal.keys":
      return { result: { sent: p.keys } };
    case "terminal.label":
      for (const [k, v] of Object.entries(p.labels ?? {}))
        if (v === "") delete t.labels[k];
        else t.labels[k] = v;
      return { result: t };
    case "terminal.kill":
      t.state = "finished";
      t.status = null;
      t.reason = "killed";
      t.exit_code = null;
      t.finished_ms = Date.now();
      return { result: t };
    case "terminal.rm":
      if (t.state !== "finished")
        return fail("live", `${t.address} is live; kill it first`);
      terminals.delete(t.address);
      return { result: { removed: t.address } };
    default:
      return fail("unsupported", `the fake core does not implement ${method}`);
  }
}

const server = net.createServer((socket) => {
  let buffer = "";
  socket.on("error", () => {});
  socket.on("data", (chunk) => {
    buffer += chunk.toString("utf8");
    for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
      const line = buffer.slice(0, at).trim();
      buffer = buffer.slice(at + 1);
      if (line === "") continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      let out;
      try {
        out = handle(msg.method, msg.params ?? {});
      } catch (e) {
        out = fail("internal", String(e));
      }
      socket.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: msg.id, ...out })}\n`,
      );
    }
  });
});

function stop() {
  server.close();
  if (!path.startsWith("\\\\")) {
    try {
      unlinkSync(path);
    } catch {
      // already gone
    }
  }
  process.exit(0);
}

try {
  if (!path.startsWith("\\\\")) unlinkSync(path);
} catch {
  // no stale socket
}
server.listen(path, () => process.stdout.write("fake-core ready\n"));
process.stdin.on("end", stop);
process.stdin.resume();
setTimeout(stop, 600_000).unref();
