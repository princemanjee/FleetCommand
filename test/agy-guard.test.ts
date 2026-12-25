// Antigravity checks never start a sign-in (tasks P10.SS1.SH1.T185, P10.SS1.SH1.T229).
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { probeProgram } from "../src/adapters.ts";
import {
  agyMaySignIn,
  agyProbeEnv,
  agySignedInHere,
  isAgyProgram,
} from "../src/agy-guard.ts";
import {
  noticeAgySignedOut,
  noticeBookPath,
  signedOutLine,
  warrantsNotice,
} from "../src/agy-notice.ts";
import type { AgyStoreCheck } from "../src/agy-store.ts";
import { agyLoginResult } from "../src/director.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "fc-agyguard-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const check =
  (state: AgyStoreCheck["state"], direct: boolean) => (): AgyStoreCheck => ({
    state,
    direct,
    detail: state,
    store: "the login Keychain",
  });

describe("agy guard", () => {
  test("agy may run here only when the owner's store is read from this very session", () => {
    expect(agySignedInHere(check("signed-in", true))).toBe(true);
    // A Mac core's session (error 36): the sign-in is there, but agy started here would not find it.
    expect(agySignedInHere(check("signed-in", false))).toBe(false);
    expect(agySignedInHere(check("signed-out", false))).toBe(false);
    expect(agySignedInHere(check("unknown", false))).toBe(false);
  });

  test("only help and version are harmless; models and print can sign in", () => {
    expect(isAgyProgram("/Users/x/.local/bin/agy")).toBe(true);
    expect(isAgyProgram("C:\\bin\\agy.exe")).toBe(true);
    expect(isAgyProgram("claude")).toBe(false);
    expect(agyMaySignIn(["agy", "models"])).toBe(true);
    expect(agyMaySignIn(["agy", "-p", "hi"])).toBe(true);
    expect(agyMaySignIn(["agy", "--help"])).toBe(false);
    expect(agyMaySignIn(["agy", "--version"])).toBe(false);
    expect(agyMaySignIn(["claude", "models"])).toBe(false);
  });

  test("the probe environment has no browser and never agy's file-store switch", () => {
    const e = agyProbeEnv({
      PATH: "/bin",
      BROWSER: "chrome",
      AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
    });
    expect(e.BROWSER).not.toBe("chrome");
    expect(e.PATH).toBe("/bin");
    expect(e.AGY_CLI_FORCE_FILE_TOKEN_STORAGE).toBeUndefined();
  });
});

// Not on Windows: the stand-in for agy is a #!/bin/sh script.
describe.skipIf(process.platform === "win32")("probeProgram with agy", () => {
  test("refused: no readable sign-in, `agy models` is not started (the stand-in leaves a mark if it runs)", () => {
    const mark = join(dir, "started");
    const sh = join(dir, "agy");
    writeFileSync(sh, `#!/bin/sh\ntouch '${mark}'\necho "id\tname"\n`);
    chmodSync(sh, 0o755);
    expect(
      probeProgram([sh, "models"], { agySignedIn: () => false }),
    ).toBeNull();
    expect(existsSync(mark)).toBe(false);
    // Help still reads: it never signs in.
    expect(
      probeProgram([sh, "--help"], { agySignedIn: () => false }),
    ).not.toBeNull();
    expect(existsSync(mark)).toBe(true);
  });

  test("allowed: signed in here, agy models runs with no stdin and no browser", () => {
    mkdirSync(join(dir, "x"));
    const sh = join(dir, "agy");
    writeFileSync(
      sh,
      '#!/bin/sh\nif [ -t 0 ]; then echo STDIN-IS-TTY; fi\nread x && echo "STDIN-OPEN"\necho "BROWSER=$BROWSER"\n',
    );
    chmodSync(sh, 0o755);
    const out =
      probeProgram([sh, "models", "--t229"], { agySignedIn: () => true }) ?? "";
    expect(out).not.toContain("STDIN");
    expect(out).not.toContain("BROWSER=chrome");
    expect(out).toContain("BROWSER=");
  });
});

describe("the Director's Antigravity result", () => {
  const at = "2026-12-21T08:00:00.000Z";

  test("only the store's signed-out and unreachable hold AGY work back", () => {
    expect(
      agyLoginResult(
        { signedIn: true, state: "signed-in", detail: "k" },
        "",
        at,
      ).signedIn,
    ).toBe(true);
    expect(
      agyLoginResult(
        { signedIn: false, state: "signed-out", detail: "k" },
        "",
        at,
      ).signedIn,
    ).toBe(false);
    expect(
      agyLoginResult(
        { signedIn: false, state: "unreachable", detail: "k" },
        "",
        at,
      ).signedIn,
    ).toBe(false);
    expect(
      agyLoginResult(
        { signedIn: false, state: "unknown", detail: "k" },
        "",
        at,
      ),
    ).toMatchObject({ signedIn: true, state: "unknown" });
  });

  test("an older fleetctl's file-only answer is no evidence: unknown, never signed out", () => {
    const r = agyLoginResult(
      {
        signedIn: false,
        detail: "not signed in (no worker sign-in file; agy was not started)",
      },
      "",
      at,
    );
    expect(r.signedIn).toBe(true);
    expect(r.state).toBe("unknown");
    expect(warrantsNotice(r.state)).toBe(false);
  });

  test("a check that printed nothing readable is unknown", () => {
    expect(agyLoginResult(undefined, "ended with 1", at)).toMatchObject({
      signedIn: true,
      state: "unknown",
      detail: "ended with 1",
    });
  });
});

describe("one chat line per machine per day, on the store's evidence only", () => {
  const at = (iso: string) => new Date(iso);
  const out = {
    state: "signed-out" as const,
    detail: "no entry in the login Keychain",
  };

  test("only signed-out and unreachable warrant a line", () => {
    expect(warrantsNotice("signed-out")).toBe(true);
    expect(warrantsNotice("unreachable")).toBe(true);
    expect(warrantsNotice("signed-in")).toBe(false);
    expect(warrantsNotice("unknown")).toBe(false);
    expect(warrantsNotice(undefined)).toBe(false);
  });

  test("names the machine and what the store said; never a FleetCommand sign-in", () => {
    const line = signedOutLine("rog", out.state, out.detail);
    expect(line).toContain("rog");
    expect(line).toContain("no entry in the login Keychain");
    expect(line).toContain("run agy in a terminal");
    expect(line).not.toContain("--code");
    const far = signedOutLine("mac", "unreachable", "nobody at the desktop");
    expect(far).toContain("cannot reach your sign-in");
    expect(far).not.toMatch(/signed out/);
  });

  test("posts once a day for a machine, again the next day, and per machine", async () => {
    const lines: string[] = [];
    const post = async (l: string) => {
      lines.push(l);
    };
    expect(
      await noticeAgySignedOut(
        dir,
        "rog",
        out,
        at("2026-12-20T08:00:00Z"),
        post,
      ),
    ).toBe(true);
    expect(
      await noticeAgySignedOut(
        dir,
        "rog",
        out,
        at("2026-12-20T20:00:00Z"),
        post,
      ),
    ).toBe(false);
    expect(
      await noticeAgySignedOut(
        dir,
        "pc",
        out,
        at("2026-12-20T20:00:00Z"),
        post,
      ),
    ).toBe(true);
    expect(
      await noticeAgySignedOut(
        dir,
        "rog",
        out,
        at("2026-12-21T00:01:00Z"),
        post,
      ),
    ).toBe(true);
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain("rog");
    expect(lines[1]).toContain("pc");
  });

  test("a failed post is not recorded, so the next check tries again", async () => {
    await expect(
      noticeAgySignedOut(
        dir,
        "rog",
        out,
        at("2026-12-20T08:00:00Z"),
        async () => {
          throw new Error("chat down");
        },
      ),
    ).rejects.toThrow("chat down");
    expect(existsSync(noticeBookPath(dir))).toBe(false);
    const lines: string[] = [];
    expect(
      await noticeAgySignedOut(
        dir,
        "rog",
        out,
        at("2026-12-20T08:05:00Z"),
        async (l: string) => {
          lines.push(l);
        },
      ),
    ).toBe(true);
  });
});
