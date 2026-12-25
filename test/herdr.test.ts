// Plan task 28: the typed herdr-core client. The check compares the committed
// `hc schema` snapshot against the generated table and the `fleetctl hc discover`
// output, and runs the client against a fake transport and a fake `hc`
// executable in a temporary directory, so it needs no running core. The same
// command on macOS and Windows: bun test test/herdr.test.ts
import { afterAll, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { main } from "../src/cli.ts";
import {
  checkGeneration,
  createHcClient,
  HcError,
  HcGenerationError,
  HcRpcError,
  type HcTransport,
} from "../src/herdr/client.ts";
import { openHcSession } from "../src/herdr/transport.ts";
import {
  HC_METHOD_NAMES,
  HC_METHODS,
  type HelloResult,
  PROTOCOL_GENERATION,
  type TerminalKillRequest,
} from "../src/herdr/types.ts";

const here = dirname(fileURLToPath(import.meta.url));
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-herdr-")));
process.env.FLEET_HOME = join(base, "fleet-home");
afterAll(() => rmSync(base, { recursive: true, force: true }));

// -- The committed schema snapshot (what `hc schema` printed). ----------------

interface SnapshotParam {
  name: string;
  required?: boolean;
}

interface SnapshotMethod {
  name: string;
  params: SnapshotParam[];
  result: { schema: { $ref: string } };
}

interface Snapshot {
  info: { title: string; version: string; description: string };
  methods: SnapshotMethod[];
}

const SNAPSHOT_FILE = join(here, "..", "src", "herdr", "schema.json");
const snapshot = JSON.parse(readFileSync(SNAPSHOT_FILE, "utf8")) as Snapshot;
const snapshotNames = snapshot.methods.map((m) => m.name);

function helloResult(generation: number): HelloResult {
  return {
    generation,
    version: "0.1.21",
    core: { id: "c1", name: "fake" },
    framed: false,
    methods: snapshotNames,
    features: [],
  };
}

// A transport that records what it was asked and answers from a table.
function fakeTransport(
  answer: (method: string, params: Record<string, unknown>) => unknown | Error,
) {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  const transport: HcTransport = {
    async request(method, params) {
      const p = params as Record<string, unknown>;
      calls.push({ method, params: p });
      const reply = answer(method, p);
      if (reply instanceof Error) throw reply;
      return reply;
    },
  };
  return { calls, transport };
}

// -- The generated types and the method table. --------------------------------

describe("the generated method table", () => {
  test("lists exactly the methods of the committed hc schema snapshot", () => {
    expect([...HC_METHOD_NAMES] as string[]).toEqual(snapshotNames);
    expect(HC_METHODS.map((m) => m.name) as string[]).toEqual(snapshotNames);
  });

  test("the required params of each method match the snapshot", () => {
    for (const method of snapshot.methods) {
      const meta = HC_METHODS.find((m) => m.name === method.name);
      expect(meta, method.name).toBeDefined();
      const required = method.params
        .filter((p) => p.required)
        .map((p) => p.name);
      expect(meta?.required, method.name).toEqual(required);
    }
  });

  test("the protocol generation constant comes from the snapshot", () => {
    const m = /Protocol generation (\d+)/.exec(snapshot.info.description);
    expect(m).not.toBeNull();
    expect(PROTOCOL_GENERATION).toBe(Number((m as RegExpExecArray)[1]));
  });

  test("the generated file records the snapshot it was generated from", () => {
    const head = readFileSync(
      join(here, "..", "src", "herdr", "types.ts"),
      "utf8",
    )
      .split("\n")
      .slice(0, 4)
      .join("\n");
    expect(head).toContain(`herdr-core ${snapshot.info.version}`);
    expect(head).toContain(`protocol generation ${PROTOCOL_GENERATION}`);
    expect(head).toContain(`${snapshot.methods.length} methods`);
  });
});

// -- The `fleetctl hc discover` command. ---------------------------------------

describe("fleetctl hc discover", () => {
  test("--json lists the same method names as hc schema", () => {
    const out: string[] = [];
    const code = main(["hc", "discover", "--json"], (l) => out.push(l));
    expect(code).toBe(0);
    const names = JSON.parse(out.join("\n")) as string[];
    expect([...names].sort()).toEqual([...snapshotNames].sort());
  });

  test("without --json it prints one name per line", () => {
    const out: string[] = [];
    const code = main(["hc", "discover"], (l) => out.push(l));
    expect(code).toBe(0);
    expect(out).toEqual(snapshotNames);
  });

  test("the client knows the same names", () => {
    const { transport } = fakeTransport(() => ({}));
    expect(createHcClient(transport).methodNames()).toEqual(snapshotNames);
  });

  test("an unknown verb or option exits non-zero with the usage", () => {
    const errs: string[] = [];
    expect(
      main(
        ["hc", "bogus"],
        () => {},
        (l) => errs.push(l),
      ),
    ).toBe(1);
    expect(errs[0]).toContain("Usage");
    expect(
      main(
        ["hc", "discover", "--nope"],
        () => {},
        (l) => errs.push(l),
      ),
    ).toBe(1);
    expect(errs[1]).toContain("unknown option --nope");
  });
});

// -- The client over a fake transport. -----------------------------------------

describe("the client", () => {
  test("hello sends the generation it speaks and accepts a matching core", async () => {
    const { calls, transport } = fakeTransport(() => helloResult(1));
    const client = createHcClient(transport);
    const result = await client.hello();
    expect(result.generation).toBe(1);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.method).toBe("hello");
    expect(calls[0]?.params.generation).toBe(PROTOCOL_GENERATION);
  });

  test("hello refuses a core that reports another generation", async () => {
    const { transport } = fakeTransport(() => helloResult(2));
    const client = createHcClient(transport);
    let error: unknown;
    try {
      await client.hello();
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(HcGenerationError);
    expect((error as HcGenerationError).reported).toBe(2);
    expect((error as Error).message).toContain("2");
    expect((error as Error).message).toContain(String(PROTOCOL_GENERATION));
  });

  test("hello refuses generation 0 too", async () => {
    const { transport } = fakeTransport(() => helloResult(0));
    await expect(createHcClient(transport).hello()).rejects.toThrow(
      HcGenerationError,
    );
  });

  test("a non-integer generation is a malformed reply, not a match", async () => {
    const reply = {
      ...helloResult(1),
      generation: "1",
    } as unknown as HelloResult;
    const { transport } = fakeTransport(() => reply);
    await expect(createHcClient(transport).hello()).rejects.toThrow(
      "malformed hello result",
    );
  });

  test("a core error reply named unsupported_generation reads clearly", async () => {
    const { transport } = fakeTransport(
      () =>
        new HcRpcError({
          code: -32000,
          message: "unsupported_generation",
          data: { kind: "unsupported_generation" },
        }),
    );
    await expect(createHcClient(transport).hello()).rejects.toThrow(
      `the core refused protocol generation ${PROTOCOL_GENERATION}`,
    );
  });

  test("checkGeneration passes a matching reply through unchanged", () => {
    const reply = helloResult(PROTOCOL_GENERATION);
    expect(checkGeneration(reply)).toBe(reply);
  });

  test("checkGeneration refuses another generation with both names", () => {
    expect(() => checkGeneration(helloResult(7))).toThrow(HcGenerationError);
    expect(() => checkGeneration(helloResult(7))).toThrow(
      `unsupported protocol generation 7 from the core (this client speaks ${PROTOCOL_GENERATION})`,
    );
  });

  test("call validates the required params and passes the request through", async () => {
    const { calls, transport } = fakeTransport(() => ({
      address: "t7",
      labels: {},
      argv: ["sh"],
      cwd: "/",
      state: "live",
      created_ms: 0,
      screen: "exact",
      cols: 80,
      rows: 24,
    }));
    const client = createHcClient(transport);
    await expect(
      client.call("terminal.kill", {} as TerminalKillRequest),
    ).rejects.toThrow(
      `missing required parameter "terminal" for method terminal.kill`,
    );
    const result = await client.call("terminal.kill", { terminal: "t7" });
    expect(result.address).toBe("t7");
    const kill = calls.find((c) => c.method === "terminal.kill");
    expect(kill?.params).toEqual({ terminal: "t7" });
  });

  test("call resolves the result typed by the method table", async () => {
    const { transport } = fakeTransport(() => ({
      version: "0.1.21",
      live: 1,
      finished: 0,
      pid: 1,
      uptime_ms: 0,
      core: { id: "c1", name: "fake" },
      holders: [],
    }));
    const client = createHcClient(transport);
    const status = await client.call("server.status", {});
    expect(status.version).toBe("0.1.21");
    expect(status.live).toBe(1);
  });
});

// -- The real transport, against a fake `hc` in a temporary directory. ---------

// A fake `hc connect`: it prints a banner line, answers one JSON-RPC line with
// what FAKE_HC_MODE picks, and stays alive (or does what the mode says).
const FAKE_HC = `
process.stdout.write("# fake hc banner\\n");
const reply = {
  hello: {
    result: { generation: 1, version: "0.1.0", core: { id: "c1", name: "fake" }, framed: false, methods: ["hello"], features: [] },
  },
  gen2: {
    result: { generation: 2, version: "2.0.0", core: { id: "c1", name: "fake" }, framed: false, methods: ["hello"], features: [] },
  },
  error: {
    error: { code: -32000, message: "unsupported_generation", data: { kind: "unsupported_generation" } },
  },
}[process.env.FAKE_HC_MODE ?? "hello"];
if (process.env.FAKE_HC_MODE === "die") {
  process.exit(3);
}
let buffer = "";
process.stdin.on("data", (chunk) => {
  buffer += chunk.toString("utf8");
  let at = buffer.indexOf("\\n");
  while (at >= 0) {
    const line = buffer.slice(0, at).trim();
    buffer = buffer.slice(at + 1);
    at = buffer.indexOf("\\n");
    if (line === "") continue;
    const req = JSON.parse(line);
    if (reply) process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, ...reply }) + "\\n");
  }
});
`;

function fakeHc(mode: string): { file: string; close(): void } {
  const file = join(base, `fake-hc-${mode}.js`);
  writeFileSync(file, FAKE_HC);
  return { file, close: () => rmSync(file, { force: true }) };
}

/** The default limit only ends a hang: it covers the start of a real program, which a busy machine makes slow. */
function openFake(mode: string, timeoutMs = 30_000) {
  const fake = fakeHc(mode);
  const session = openHcSession({
    program: process.execPath,
    args: [fake.file],
    timeoutMs,
    env: { FAKE_HC_MODE: mode },
  });
  return { fake, session };
}

describe("the real transport against a fake hc", () => {
  test("a matching generation comes back through the pipe", async () => {
    const { session, fake } = openFake("hello");
    const client = createHcClient(session);
    const result = await client.hello();
    session.close();
    fake.close();
    expect(result.generation).toBe(1);
    expect(result.core.name).toBe("fake");
  });

  test("a different generation is refused through the pipe", async () => {
    const { session, fake } = openFake("gen2");
    const client = createHcClient(session);
    let error: unknown;
    try {
      await client.hello();
    } catch (e) {
      error = e;
    }
    session.close();
    fake.close();
    expect(error).toBeInstanceOf(HcGenerationError);
    expect((error as HcGenerationError).reported).toBe(2);
  });

  test("an error reply becomes an HcRpcError with the stable kind", async () => {
    const { session, fake } = openFake("error");
    let error: unknown;
    try {
      await session.request("hello", {});
    } catch (e) {
      error = e;
    }
    session.close();
    fake.close();
    expect(error).toBeInstanceOf(HcRpcError);
    expect((error as HcRpcError).code).toBe(-32000);
    expect((error as HcRpcError).kind).toBe("unsupported_generation");
  });

  test("a core that dies without answering rejects the request", async () => {
    const { session, fake } = openFake("die");
    let error: unknown;
    try {
      await session.request("server.status", {});
    } catch (e) {
      error = e;
    }
    session.close();
    fake.close();
    expect(error).toBeInstanceOf(HcError);
    expect((error as Error).message).toContain("exited");
    expect((error as Error).message).toContain("3");
  });

  test("a silent core times out", async () => {
    const { session, fake } = openFake("silent", 300);
    let error: unknown;
    try {
      await session.request("server.status", {});
    } catch (e) {
      error = e;
    }
    session.close();
    fake.close();
    expect(error).toBeInstanceOf(HcError);
    expect((error as Error).message).toContain("timed out after 300 ms");
  });
});

test("the fake hc files were all cleaned up", () => {
  expect(existsSync(join(base, "fake-hc-hello.js"))).toBe(false);
});
