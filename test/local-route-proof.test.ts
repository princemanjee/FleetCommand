// Plan task 123, proof run: launch Codex through its adapter on the local route
// against a real local model server, give it a small coding task whose check
// either passes or fails, and look at what was recorded. It costs only local
// compute, but it needs a server, a harness and a key, so it runs only when
// FLEET_PROOF_LOCAL is set. Settings (environment variables):
//   FLEET_PROOF_LOCAL=1
//   FLEET_PROOF_LOCAL_PROGRAM   the Codex program to launch (a private install)
//   FLEET_PROOF_LOCAL_MODEL     the model name the server serves
//   FLEET_PROOF_LOCAL_SERVER    the server's /v1 address (default http://127.0.0.1:8000/v1)
//   FLEET_PROOF_LOCAL_ON        a Sector the server is on, when it is not this machine
//   FLEET_PROOF_LOCAL_KEY_FILE  a file holding the key (read into memory only), or
//   FLEET_PROOF_LOCAL_KEY_FROM  <sector>:<path> to read that file on a Sector through hc exec
// The key goes into the operating system's secret store under a throwaway name
// and is removed afterwards; its value is checked to be in no file the run
// wrote. It runs in a private herdr-core, never the default session. The same
// command on macOS and Windows (PowerShell: set the variables with $env:):
//   FLEET_PROOF_LOCAL=1 ... bun test --timeout 900000 test/local-route-proof.test.ts
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  lstatSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeAgent, findShipClass, listAgents } from "../src/adapters.ts";
import { createHcClient } from "../src/herdr/client.ts";
import { connectHc, type HcSession } from "../src/herdr/transport.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import { LOCAL_RUN_EVENT, launchLocalAgent } from "../src/local-route.ts";
import { dropSecret, storeSecret } from "../src/secret-store.ts";
import { findHc, type PrivateCore, startPrivateCore } from "./private-core.ts";

const on = process.env.FLEET_PROOF_LOCAL_ON;
const program = process.env.FLEET_PROOF_LOCAL_PROGRAM;
const model = process.env.FLEET_PROOF_LOCAL_MODEL;
const hc = findHc();
const enabled =
  process.env.FLEET_PROOF_LOCAL !== undefined &&
  program !== undefined &&
  model !== undefined &&
  hc !== undefined;

/** The key, read into memory only: from a local file or, through hc exec, from a Sector's. */
function readKey(): string {
  const file = process.env.FLEET_PROOF_LOCAL_KEY_FILE;
  if (file !== undefined) return readFileSync(file, "utf8").trim();
  const from = process.env.FLEET_PROOF_LOCAL_KEY_FROM ?? "";
  const i = from.indexOf(":");
  if (i < 1) throw new Error("set FLEET_PROOF_LOCAL_KEY_FILE or _KEY_FROM");
  const r = spawnSync(
    hc as string,
    ["exec", "--on", from.slice(0, i), "--", "/bin/cat", from.slice(i + 1)],
    { encoding: "utf8", env: { ...process.env, MSYS_NO_PATHCONV: "1" } },
  );
  if (r.status !== 0) throw new Error("could not read the key from the Sector");
  return r.stdout.trim();
}

/** The files under `root` whose text holds `value`; names only, so a failure never prints the value. */
function filesHolding(root: string, value: string): string[] {
  const found: string[] = [];
  for (const name of readdirSync(root)) {
    const p = join(root, name);
    if (name === ".git") continue;
    let info: ReturnType<typeof lstatSync>;
    try {
      info = lstatSync(p);
    } catch {
      continue;
    }
    if (info.isDirectory()) found.push(...filesHolding(p, value));
    // only regular files: a socket or pipe is no file and cannot be opened
    else if (info.isFile()) {
      let bytes: Buffer;
      try {
        bytes = readFileSync(p);
      } catch {
        continue; // a file the running core holds locked (Windows) cannot be read
      }
      if (bytes.includes(value)) found.push(p);
    }
  }
  return found;
}

describe.skipIf(!enabled)(
  "a local model answers a coding task (opt-in: FLEET_PROOF_LOCAL)",
  () => {
    let core: PrivateCore;
    let session: HcSession | undefined;
    let sectors: HcSession | undefined;
    let dir: string;
    const keyName = `fc-proof-${process.pid}`;
    let key = "";
    const prevHome = process.env.FLEET_HOME;

    beforeAll(() => {
      core = startPrivateCore(hc as string);
      dir = mkdtempSync(join(tmpdir(), "fc-lp-"));
      process.env.FLEET_HOME = join(dir, "fleet-home");
    });
    afterAll(async () => {
      await dropSecret(keyName).catch(() => undefined);
      if (prevHome === undefined) delete process.env.FLEET_HOME;
      else process.env.FLEET_HOME = prevHome;
      session?.close();
      sectors?.close();
      core?.stop();
      rmSync(dir, { recursive: true, force: true });
    });

    test("launched through its adapter, Codex fixes the code, the check passes and the ledger says it was local", async () => {
      key = readKey();
      mkdirSync(join(dir, "codex-home"));
      await storeSecret(keyName, key, { kind: "key", agent: "proof" });

      // A throwaway commissioned repository with a small task whose check fails.
      const repo = join(dir, "repo");
      mkdirSync(join(repo, ".fleet", "ledger"), { recursive: true });
      writeFileSync(
        join(repo, "calc.mjs"),
        "export function add(a, b) {\n  return a - b;\n}\n",
      );
      writeFileSync(
        join(repo, "check.mjs"),
        'import { add } from "./calc.mjs";\nif (add(2, 3) !== 5) {\n  console.error("add(2, 3) is", add(2, 3));\n  process.exit(1);\n}\nconsole.log("check ok");\n',
      );
      const git = (...a: string[]) =>
        spawnSync("git", a, { cwd: repo, encoding: "utf8" });
      git("init", "-q", ".");
      const check = () =>
        spawnSync(process.execPath, ["check.mjs"], {
          cwd: repo,
          encoding: "utf8",
        });
      expect(check().status).toBe(1);

      session = await core.connect(60_000);
      const client = createHcClient(session);
      await client.hello();
      if (on !== undefined) {
        // The Sector list comes from the core in use (a read-only call); the
        // tunnel and the agent run in the private core.
        sectors = await connectHc();
      }
      const sectorClient =
        sectors === undefined ? undefined : createHcClient(sectors);

      const launched = await launchLocalAgent(
        client,
        findShipClass("codex"),
        {
          server:
            process.env.FLEET_PROOF_LOCAL_SERVER ?? "http://127.0.0.1:8000/v1",
          model: model as string,
          keyName,
          ...(on === undefined ? {} : { on }),
          program: program as string,
        },
        {
          cwd: repo,
          name: "proof-local",
          message:
            "Fix calc.mjs so that `node check.mjs` passes. Change only calc.mjs, then stop.",
          // The folder is a throwaway: no approvals to wait for.
          extraArgs: ["--dangerously-bypass-approvals-and-sandbox"],
          // A private Codex home, so nothing is written to the real one.
          env: { CODEX_HOME: join(dir, "codex-home") },
          readyTimeoutMs: 120_000,
        },
        { sectors: sectorClient },
      );

      // Wait for the agent to start work and come back to idle, with the check passing.
      let sawWorking = false;
      let ok = false;
      const seen: string[] = [];
      const end = Date.now() + 600_000;
      while (Date.now() < end) {
        const [row] = (await listAgents(client)).filter(
          (a) => a.address === launched.address,
        );
        const state = row?.state ?? "gone";
        if (seen.at(-1) !== state) seen.push(state);
        if (row?.state === "working") sawWorking = true;
        if (sawWorking && row?.state === "idle" && check().status === 0) {
          ok = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 2000));
      }
      console.log(
        `proof local ${process.platform}${on ? ` via ${on}` : ""}: states=${seen.join(" -> ")} check=${check().stdout.trim()}`,
      );
      await closeAgent(client, launched.address);
      expect(ok).toBe(true);
      expect(readFileSync(join(repo, "calc.mjs"), "utf8")).toContain("a + b");

      const { records } = readLedger(ledgerPath(repo));
      const run = records.find((r) => r.kind === LOCAL_RUN_EVENT);
      expect(run?.data).toMatchObject({
        route: "local",
        outside_starfleet_command: true,
        model,
        key_name: keyName,
      });
      // The key is in no file the run wrote: the repository, its ledger, the fleet home.
      expect(filesHolding(dir, key)).toEqual([]);
      // nor in anything the private core kept
      expect(filesHolding(core.stateRoot, key)).toEqual([]);
      // and closing the agent closed the tunnel with it
      if (on !== undefined) expect(launched.tunnel).not.toBeNull();
      const left = await client.call("terminal.list", {});
      expect(left.terminals.filter((t) => t.state === "live")).toHaveLength(0);
    });
  },
);
