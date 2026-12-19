// Real-core integration for the terminal bridge (task P22.SS2.SH1.T1): a private herdr-core starts
// a kept shell exactly as `fleetctl term open` asks (no argv, keep: true, fleet.role=shell), then a
// test viewer connects to the localhost bridge, types a shell command and reads its output.
// Skips itself where there is no `hc` program; never touches the core in use.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHcClient } from "../src/herdr/client.ts";
import { createTerminalOps } from "../src/herdr/terminal.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import {
  type BridgeTerminalInfo,
  generateBridgeToken,
  startTermBridge,
  type TermBridge,
} from "../src/term-bridge.ts";
import { connectViewer, type TestViewer } from "./fixtures/term-viewer.ts";
import { findHc, type PrivateCore, startPrivateCore } from "./private-core.ts";

const hc = findHc();
const skip = hc === undefined;

describe.skipIf(skip)("the terminal bridge over a private core", () => {
  let core: PrivateCore;
  let session: HcSession | undefined;
  let bridge: TermBridge | undefined;
  let viewer: TestViewer | undefined;
  let folder = "";
  let address = "";
  let terminalSession: HcSession | undefined;

  beforeAll(() => {
    core = startPrivateCore(hc as string);
  });

  afterAll(async () => {
    viewer?.close();
    await bridge?.stop();
    session?.close();
    terminalSession?.close();
    core?.stop();
    if (folder !== "") rmSync(folder, { recursive: true, force: true });
  });

  test("opens a kept shell and serves it to a viewer that types and reads output", async () => {
    folder = mkdtempSync(join(tmpdir(), "fleet-term-core-"));
    session = await core.connect(60_000);
    const client = createHcClient(session);
    await client.hello();
    const ops = createTerminalOps(client);

    const run = await client.call("terminal.run", {
      cwd: folder,
      keep: true,
      labels: { "fleet.role": "shell", "fleet.task": "TEST" },
      no_parent: true,
      outlive_parent: true,
      no_notify: true,
    });
    address = run.address;
    expect(run.state).toBe("live");
    expect(run.labels).toEqual({ "fleet.role": "shell", "fleet.task": "TEST" });

    const token = generateBridgeToken();
    const info = (): Promise<BridgeTerminalInfo> =>
      client.call("terminal.get", { terminal: address });
    bridge = await startTermBridge({
      terminal: address,
      ops: createTerminalOps(client),
      token,
      pollMs: 100,
      infoEveryMs: 0,
      info,
    });
    viewer = await connectViewer(
      `ws://127.0.0.1:${bridge.port}/?token=${token}`,
    );
    const hello = await viewer.hello();
    expect(hello.shell.length).toBeGreaterThan(0);
    expect(hello.folder).toBe(folder);

    viewer.sendInput("echo BRIDGE-OK\n");
    const out = await viewer.waitOutput("BRIDGE-OK", 15_000);
    expect(out).toContain("BRIDGE-OK");

    // Reconnect from where the first viewer stopped: output after that arrives.
    const at = viewer.streamOffset;
    viewer.close();
    viewer = undefined;
    viewer = await connectViewer(
      `ws://127.0.0.1:${bridge.port}/?token=${token}&offset=${at}`,
    );
    const again = await viewer.hello();
    expect(again.offset).toBe(at);
    viewer.sendInput("echo SECOND-OK\n");
    const missed = await viewer.waitOutput("SECOND-OK", 15_000);
    expect(missed).toContain("SECOND-OK");

    // Clean up the kept shell on the private core.
    await ops.kill(address).catch(() => undefined);
    await ops.remove(address).catch(() => undefined);
  }, 60_000);
});
