// Plan task 30: terminal operations. The unit tests run against a fake client.
// The integration test starts its own herdr-core in a private session (see
// test/private-core.ts), starts a program in it, sends it a line, reads the line
// back, waits for it to exit and removes the terminal; it never touches the core
// in use, and it skips itself where there is no `hc` program.
// The same command on macOS and Windows: bun test test/terminal.test.ts
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHcClient, HcRpcError } from "../src/herdr/client.ts";
import {
  checkArgv,
  createTerminalOps,
  DEFAULT_WAIT_SECONDS,
  HcArgvError,
} from "../src/herdr/terminal.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import { findHc, type PrivateCore, startPrivateCore } from "./private-core.ts";

/** A fake client: records each call and answers with a canned object. */
function fakeClient() {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  const client = {
    // biome-ignore lint/suspicious/noExplicitAny: a test double for the generic client
    call: (async (method: string, params: any) => {
      calls.push({ method, params });
      return {};
    }) as never,
  };
  return { client, calls };
}

describe("argument lists", () => {
  test("a shell line, an empty list and non-strings are refused", () => {
    expect(() => checkArgv("echo hi && rm -rf x")).toThrow(HcArgvError);
    expect(() => checkArgv([])).toThrow(HcArgvError);
    expect(() => checkArgv([""])).toThrow(HcArgvError);
    expect(() => checkArgv(["a", 1])).toThrow(HcArgvError);
    expect(() => checkArgv(undefined)).toThrow(HcArgvError);
    expect(checkArgv(["prog", "a b", "$HOME; x"])).toEqual([
      "prog",
      "a b",
      "$HOME; x",
    ]);
  });

  test("run passes argv through unchanged and never sends a line", async () => {
    const { client, calls } = fakeClient();
    const ops = createTerminalOps(client);
    const argv = ["prog", "a b", "c;d", "$HOME"];
    await ops.run(argv, { name: "job", cwd: "/work", labels: { k: "v" } });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.method).toBe("terminal.run");
    expect(calls[0]?.params).toEqual({
      name: "job",
      cwd: "/work",
      labels: { k: "v" },
      argv,
    });
    expect("line" in (calls[0]?.params ?? {})).toBe(false);
    // the list sent is a copy: changing the caller's does not change the request
    argv.push("late");
    expect((calls[0]?.params.argv as string[]).includes("late")).toBe(false);
  });

  test("run refuses a shell line and a string program, and sends nothing", () => {
    const { client, calls } = fakeClient();
    const ops = createTerminalOps(client);
    expect(() => ops.run("echo hi" as never)).toThrow(HcArgvError);
    expect(() => ops.run([])).toThrow(HcArgvError);
    expect(() => ops.run(["prog"], { line: "echo hi" } as never)).toThrow(
      HcArgvError,
    );
    expect(calls).toHaveLength(0);
  });
});

describe("the other operations map to terminal.* methods", () => {
  test("send, read, wait, keys, kill, remove and label", async () => {
    const { client, calls } = fakeClient();
    const ops = createTerminalOps(client);
    await ops.send("t1", "hello", { wait: true, timeout: 3 });
    await ops.read("t1", 20);
    await ops.read("t1");
    await ops.wait("t1");
    await ops.wait("t1", { timeout: 30, output: "ready" });
    await ops.keys("t1", ["ctrl+c", "enter"]);
    await ops.kill("t1");
    await ops.remove("t1");
    await ops.label("t1", { a: "1", b: "" });
    expect(calls).toEqual([
      {
        method: "terminal.send",
        params: { wait: true, timeout: 3, terminal: "t1", text: "hello" },
      },
      { method: "terminal.read", params: { terminal: "t1", lines: 20 } },
      { method: "terminal.read", params: { terminal: "t1" } },
      {
        method: "terminal.wait",
        params: { terminal: "t1", timeout: DEFAULT_WAIT_SECONDS },
      },
      {
        method: "terminal.wait",
        params: { terminal: "t1", timeout: 30, output: "ready" },
      },
      {
        method: "terminal.keys",
        params: { terminal: "t1", keys: ["ctrl+c", "enter"] },
      },
      { method: "terminal.kill", params: { terminal: "t1" } },
      { method: "terminal.rm", params: { terminal: "t1" } },
      {
        method: "terminal.label",
        params: { terminal: "t1", labels: { a: "1", b: "" } },
      },
    ]);
  });

  test("bad input is refused before anything is sent", () => {
    const { client, calls } = fakeClient();
    const ops = createTerminalOps(client);
    expect(() => ops.send("", "x")).toThrow("terminal address");
    expect(() => ops.read("  ")).toThrow("terminal address");
    expect(() => ops.keys("t1", [])).toThrow("key names");
    expect(() => ops.keys("t1", ["a", ""])).toThrow("key names");
    expect(() => ops.label("t1", {})).toThrow("key=value");
    expect(() => ops.label("t1", { "a=b": "c" })).toThrow("key=value");
    expect(() => ops.kill(undefined as never)).toThrow("terminal address");
    expect(calls).toHaveLength(0);
  });
});

// ---- the integration test: a private core, a real program ----

const hc = findHc();
const skip = hc === undefined;

/** A program that reports it is up, echoes each line it is sent, and exits on "quit". */
const ECHO_PROGRAM = [
  "process.stdin.setEncoding('utf8');",
  "let b='';",
  "process.stdin.on('data',d=>{b+=d;let i;",
  "while((i=b.search(/\\r?\\n/))>=0){const l=b.slice(0,i);b=b.slice(i).replace(/^\\r?\\n/,'');",
  "if(l==='quit')process.exit(7);console.log('GOT['+l+']');}});",
  "console.log('READY');setInterval(()=>{},1000);",
].join("");

describe.skipIf(skip)("terminal operations in a private core", () => {
  let core: PrivateCore;
  let session: HcSession;

  beforeAll(() => {
    core = startPrivateCore(hc as string);
  });
  afterAll(() => {
    session?.close();
    core?.stop();
  });

  test("start, send a line, read it back, wait for exit, remove", async () => {
    expect(core.session).not.toBe("default");
    session = await core.connect(60_000);
    const client = createHcClient(session);
    await client.hello();
    const ops = createTerminalOps(client);

    // start a program from an argument list (the arguments hold spaces and a quote)
    const started = await ops.run([process.execPath, "-e", ECHO_PROGRAM], {
      name: "echo30",
      no_parent: true,
      labels: { task: "t30" },
    });
    expect(started.state).toBe("live");
    const address = started.address;

    // the terminal is in this private core's list, and not anywhere else
    const listed = await client.call("terminal.list", {});
    expect(listed.terminals.map((t) => t.address)).toContain(address);

    // send it a line; read the program's reply to it back
    const token = `line-${Date.now()}`;
    await ops.send("echo30", token);
    let text = "";
    const deadline = Date.now() + 40_000;
    while (!text.includes(`GOT[${token}]`) && Date.now() < deadline) {
      text = (await ops.read(address, 50)).text;
      if (!text.includes(`GOT[${token}]`))
        await new Promise((r) => setTimeout(r, 250));
    }
    expect(text).toContain(`GOT[${token}]`);

    // labels
    const labelled = await ops.label(address, { stage: "echoed", task: "" });
    expect(labelled.labels).toEqual({ stage: "echoed" });

    // press keys to send the line that makes it exit with code 7
    await ops.keys(address, ["q", "u", "i", "t", "enter"]);
    const ended = await ops.wait(address, { timeout: 40 });
    expect(ended.ended).toBe(true);
    expect(ended.reason).toBe("exit");
    expect(ended.exit_code).toBe(7);

    // a finished terminal can be removed, and is then gone
    const removed = await ops.remove(address);
    expect(removed.removed).toBe(address);
    const after = await client.call("terminal.list", { all: true });
    expect(after.terminals.map((t) => t.address)).not.toContain(address);
  });

  test("kill ends a live program, and a live terminal cannot be removed", async () => {
    session ??= await core.connect(60_000);
    const ops = createTerminalOps(createHcClient(session));
    const started = await ops.run(
      [process.execPath, "-e", "setInterval(()=>{},1000)"],
      { no_parent: true },
    );
    const address = started.address;

    const refused = await ops.remove(address).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(refused).toBeInstanceOf(HcRpcError);
    expect((refused as HcRpcError).kind).toBe("live");

    const killed = await ops.kill(address);
    expect(killed.state).toBe("finished");
    await ops.remove(address);
  });

  test("a wait that times out is a check-in, not an error", async () => {
    session ??= await core.connect(60_000);
    const ops = createTerminalOps(createHcClient(session));
    const started = await ops.run(
      [process.execPath, "-e", "setInterval(()=>{},1000)"],
      { no_parent: true },
    );
    const checkin = await ops.wait(started.address, { timeout: 1 });
    expect(checkin.ended).toBe(false);
    expect(checkin.reason).toBe("timeout");
    await ops.kill(started.address);
    await ops.remove(started.address);
  });
});
