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
  readSigninScreen,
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

describe("reading agy's sign-in screen", () => {
  test("the code screen gives the link joined into one line", () => {
    const screen = [
      " Open the URL below in your browser:",
      " ────────────────────",
      "https://accounts.google.com/o/oauth2/auth?access_type=offline&client_id=88",
      "4354919052&state=U1rVN",
      " ────────────────────",
      "",
      " After authenticating, copy the code displayed in the browser and paste it below:",
      " authorization code...",
    ].join("\n");
    expect(readSigninScreen(screen)).toEqual({
      kind: "url",
      url: "https://accounts.google.com/o/oauth2/auth?access_type=offline&client_id=884354919052&state=U1rVN",
    });
  });

  test("the menu, and Google's refusal of a code, are told apart", () => {
    expect(
      readSigninScreen(
        " You are currently not signed in.\n Select login method:\n > 1. Continue with Google",
      ).kind,
    ).toBe("menu");
    expect(
      readSigninScreen(
        ' Got an error: token exchange failed: oauth2: "invalid_grant" "Malformed auth code."\n Press any key to go back.',
      ),
    ).toEqual({
      kind: "error",
      message:
        'token exchange failed: oauth2: "invalid_grant" "Malformed auth code."',
    });
  });
});

describe("fleetctl signin", () => {
  test("--code refuses what is not a code before reaching the core", async () => {
    const a = capture();
    expect(
      await runSigninCommand(["antigravity", "--code", "my password"], {
        ...a.o,
        findProgram: found("/opt/agy"),
        connect: () => {
          throw new Error("must not connect");
        },
      }),
    ).toBe(1);
    expect(a.err.join("\n")).toContain("not an authorization code");
    const b = capture();
    expect(
      await runSigninCommand(["antigravity", "--code", "-", "--check"], b.o),
    ).toBe(1);
    expect(b.err).toEqual([SIGNIN_USAGE]);
  });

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
      keychainAgy: () => [],
      signedOutHere: () => false,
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

  test("--check fails while a Keychain-mode agy runs, naming it, even when agy answers", async () => {
    const a = capture();
    const code = await runSigninCommand(["antigravity", "--check"], {
      ...a.o,
      findProgram: found("/opt/agy"),
      keychainAgy: () => [{ pid: 9260, started: "Tue Dec 15 00:33:41 2026" }],
      signedOutHere: () => false,
      runCheck: () => ({ status: 0, output: "OK" }),
    });
    expect(code).toBe(1);
    expect(a.out.join("\n")).toContain("agy process 9260");
    expect(a.out.join("\n")).toContain("Keychain");
  });

  test("--check with no worker sign-in file never starts agy (no hidden sign-in) and says signed out", async () => {
    const a = capture();
    const code = await runSigninCommand(["antigravity", "--check", "--json"], {
      ...a.o,
      findProgram: found("/opt/agy"),
      keychainAgy: () => [],
      signedOutHere: () => true,
      runCheck: () => {
        throw new Error("agy must not start while signed out");
      },
    });
    expect(code).toBe(1);
    expect(JSON.parse(a.out[0] as string)).toMatchObject({
      signedIn: false,
    });
  });

  test("--check that finds no sign-in exits 1 and names the command to run", async () => {
    const a = capture();
    const code = await runSigninCommand(["antigravity", "--check"], {
      ...a.o,
      findProgram: found("/opt/agy"),
      keychainAgy: () => [],
      signedOutHere: () => false,
      runCheck: () => ({ status: 1, output: "Authentication required." }),
    });
    expect(code).toBe(1);
    expect(a.out.join("\n")).toContain("run: fleetctl signin antigravity");
  });
});

// Not on Windows: the stand-in for agy is a #!/bin/sh script.
describe.skipIf(findHc() === undefined || process.platform === "win32")(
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
      // A stand-in for agy that draws its code screen (the link wrapped over two lines) and waits.
      const sh = join(dir, "agy");
      writeFileSync(
        sh,
        "#!/bin/sh\nprintf ' Open the URL below in your browser:\\n ──────────\\nhttps://accounts.google.com/o/oauth2/auth?a=1\\n&state=xyz\\n ──────────\\n paste it below:\\n'\nsleep 60\n",
      );
      chmodSync(sh, 0o755);
      const o = (c: ReturnType<typeof capture>) => ({
        ...c.o,
        connect: () => core.connect(60_000),
        findProgram: found(sh),
        keychainAgy: () => [],
        waitMs: 10_000,
        sleep: (ms: number) =>
          new Promise<void>((r) => setTimeout(r, Math.min(ms, 200))),
      });
      const a = capture();
      expect(await runSigninCommand(["antigravity", "--json"], o(a))).toBe(0);
      const started = JSON.parse(a.out[0] as string);
      expect(started.started).toBe(true);
      // The wrapped link comes back on one line.
      expect(started.url).toBe(
        "https://accounts.google.com/o/oauth2/auth?a=1&state=xyz",
      );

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
        `reopened the antigravity sign-in in terminal ${started.address}`,
      );
    });
  },
);
