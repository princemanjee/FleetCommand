// The NATS client protocol, only as far as the window WebSocket proof needs it
// (task P26.SS1.SH1.T1): read INFO, send CONNECT, then PING and wait for PONG.
// Plain ES module with no imports, so the same file runs under Bun (tests) and in
// the Herdr mod runtime (QuickJS), where TextDecoder may not exist.

/** Bytes or text from a WebSocket frame, as text. The control lines are ASCII. */
function asText(data) {
  if (typeof data === "string") return data;
  let out = "";
  for (let i = 0; i < data.length; i += 4096)
    out += String.fromCharCode.apply(null, Array.from(data.subarray(i, i + 4096)));
  return out;
}

/** Reads whole protocol lines from a socket whose frames may split or join them. */
function lineReader(socket) {
  let buf = "";
  return async function next() {
    for (;;) {
      const at = buf.indexOf("\r\n");
      if (at >= 0) {
        const line = buf.slice(0, at);
        buf = buf.slice(at + 2);
        return line;
      }
      buf += asText(await socket.read());
    }
  };
}

/** Next line that is not a server PING (answered) or +OK. Throws on -ERR. */
async function nextOp(next, socket) {
  for (;;) {
    const line = await next();
    if (line === "PING") {
      await socket.write("PONG\r\n");
      continue;
    }
    if (line === "+OK" || line === "") continue;
    if (line.startsWith("-ERR")) throw new Error(`nats-server refused: ${line.slice(5)}`);
    return line;
  }
}

/**
 * Handshake and `rounds` timed PING/PONG round trips on an open socket
 * ({ read, write }). `now` is the clock in milliseconds. Answers the server's INFO
 * and the samples in milliseconds.
 */
export async function pingRounds(socket, opts = {}) {
  const rounds = opts.rounds ?? 100;
  const now = opts.now ?? (() => (globalThis.performance?.now ? performance.now() : Date.now()));
  const next = lineReader(socket);
  const first = await nextOp(next, socket);
  if (!first.startsWith("INFO ")) throw new Error(`expected INFO from nats-server, got: ${first.slice(0, 80)}`);
  const info = JSON.parse(first.slice(5));
  const connect = {
    verbose: false,
    pedantic: false,
    tls_required: false,
    lang: "herdr-mod",
    version: "0.0.1",
    protocol: 1,
    echo: false,
    ...(opts.user ? { user: opts.user, pass: opts.pass } : {}),
  };
  await socket.write(`CONNECT ${JSON.stringify(connect)}\r\n`);
  // An untimed first PING: a refused CONNECT answers -ERR here instead of PONG.
  await socket.write("PING\r\n");
  const ok = await nextOp(next, socket);
  if (ok !== "PONG") throw new Error(`expected PONG, got: ${ok.slice(0, 80)}`);
  const samples = [];
  for (let i = 0; i < rounds; i++) {
    const t0 = now();
    await socket.write("PING\r\n");
    const op = await nextOp(next, socket);
    if (op !== "PONG") throw new Error(`expected PONG, got: ${op.slice(0, 80)}`);
    samples.push(now() - t0);
  }
  return { info, samples };
}

/** Median and worst of round-trip samples. */
export function summarise(samples) {
  const s = [...samples].sort((a, b) => a - b);
  const n = s.length;
  const median = n === 0 ? 0 : n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
  return { n, median, worst: n === 0 ? 0 : s[n - 1] };
}
