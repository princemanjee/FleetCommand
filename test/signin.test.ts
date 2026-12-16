// `fleetctl signin` (task P10.SS1.SH1.T96): Antigravity is signed in with the environment its
// workers get, so the sign-in lands in agy's file store, which a worker reads whatever shell
// herdr-core was started from.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGY_FILE_TOKEN_ENV } from "../src/adapters.ts";
import { createHcClient } from "../src/herdr/client.ts";
import {
  readCheck,
  runSigninCommand,
  SIGNIN_LABEL,
  SIGNIN_USAGE,
} from "../src/signin.ts";
import { findHc, type PrivateCore, startPrivateCore } from "./private-core.ts";

const found = (path: string | null) => () => ({
  path,
  pathEnv: "/usr/bin:/bin",
  searched: ["/usr/bin", "/bin"],
});

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    o: { out: (l: string) => out.push(l), err: (l: string) => err.push(l) },
  };
}

describe("reading the check", () => {
  test("an answer and exit 0 is signed in", () => {
    expect(readCheck({ status: 0, output: "OK\n" })).toEqual({
      signedIn: true,
      detail: "answered: OK",
    });
  });

  test("agy's sign-in words are not signed in, whatever the exit code", () => {
    // What agy 1.5 prints in print mode with no sign-in (read on the Mac, 16 Dec).
    const r = readCheck({
      status: 1,
      output:
        "Authentication required. Please visit the URL to log in:\n  https://accounts.google.com/...\nerror: authentication failed or timed out\n",
    });
    expect(r.signedIn).toBe(false);
    expect(r.detail).toContain("authentication required");
    expect(
      readCheck({ status: 0, output: "You are not logged into Antigravity." })
        .signedIn,
    ).toBe(false);
  });

  test("a check that timed out is not signed in and says so", () => {
    const r = readCheck({ status: null, output: "" });
    expect(r.signedIn).toBe(false);
    expect(r.detail).toContain("timed out");
  });
});

describe("fleetctl signin", () => {
  test("names its usage without a class, and refuses a class it cannot sign in", async () => {
    const a = capture();
    expect(await runSigninCommand([], a.o)).toBe(1);
    expect(a.err).toEqual([SIGNIN_USAGE]);
    const b = capture();
    expect(await runSigninCommand(["claude-code"], b.o)).toBe(1);
    expect(b.err.join("\n")).toContain('no sign-in for "claude-code"');
  });

  test("a missing agy is named before anything starts", async () => {
    const a = capture();
    expect(
      await runSigninCommand(["antigravity", "--check"], {
        ...a.o,
        findProgram: found(null),
        runCheck: () => {
          throw new Error("must not run");
        },
      }),
    ).toBe(1);
    expect(a.err.join("\n")).toContain("the agy program was not found");
  });

  test("--check runs agy unattended with the worker's file store forced", async () => {
    const seen: { argv: string[]; env: Record<string, string> }[] = [];
    const a = capture();
    const code = await runSigninCommand(["antigravity", "--check", "--json"], {
      ...a.o,
      findProgram: found("/opt/agy"),
      runCheck: (argv, env) => {
        seen.push({ argv, env });
        return { status: 0, output: "OK" };
      },
    });
    expect(code).toBe(0);
    expect(seen[0]?.argv[0]).toBe("/opt/agy");
    expect(seen[0]?.argv).toContain("-p");
    expect(seen[0]?.env[AGY_FILE_TOKEN_ENV]).toBe("1");
    expect(seen[0]?.env.PATH).toBe("/usr/bin:/bin");
    expect(JSON.parse(a.out[0] as string)).toMatchObject({
      class: "antigravity",
      signedIn: true,
    });
  });

  test("--check that finds no sign-in exits 1 and names the command to run", async () => {
    const a = capture();
    const code = await runSigninCommand(["antigravity", "--check"], {
      ...a.o,
      findProgram: found("/opt/agy"),
      runCheck: () => ({ status: 1, output: "Authentication required." }),
    });
    expect(code).toBe(1);
    expect(a.out.join("\n")).toContain("run: fleetctl signin antigravity");
  });
});

describe.skipIf(findHc() === undefined)(
  "fleetctl signin in a private core",
  () => {
    let core: PrivateCore;
    let dir: string;
    beforeAll(() => {
      core = startPrivateCore(findHc() as string);
      dir = mkdtempSync(join(tmpdir(), "fc-signin-"));
    });
    afterAll(() => {
      core?.stop();
      rmSync(dir, { recursive: true, force: true });
    });

    test("starts one labelled sign-in terminal with the worker's environment, and does not start a second", async () => {
      // A stand-in for agy that waits like the sign-in menu does, whatever flags it is given.
      const sh = join(dir, "agy");
      writeFileSync(sh, "#!/bin/sh\nsleep 60\n");
      chmodSync(sh, 0o755);
      const o = (c: ReturnType<typeof capture>) => ({
        ...c.o,
        connect: () => core.connect(60_000),
        findProgram: found(sh),
      });
      const a = capture();
      expect(await runSigninCommand(["antigravity", "--json"], o(a))).toBe(0);
      const started = JSON.parse(a.out[0] as string);
      expect(started.started).toBe(true);
      expect(started.steps.join("\n")).toContain(started.address);

      const session = await core.connect(60_000);
      try {
        const client = createHcClient(session);
        await client.hello();
        const { terminals } = await client.call("terminal.list", { all: true });
        const mine = terminals.filter(
          (t) => t.labels?.[SIGNIN_LABEL] === "antigravity",
        );
        expect(mine.map((t) => t.address)).toEqual([started.address]);
        expect(mine[0]?.name).toBe("signin-antigravity");
      } finally {
        session.close();
      }

      const b = capture();
      expect(await runSigninCommand(["antigravity"], o(b))).toBe(0);
      expect(b.out.join("\n")).toContain(
        `already open in terminal ${started.address}`,
      );
    });
  },
);
