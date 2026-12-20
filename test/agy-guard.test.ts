// Antigravity checks never open a hidden sign-in (task P10.SS1.SH1.T185).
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
import { dirname, join } from "node:path";
import { probeProgram } from "../src/adapters.ts";
import {
  agyMaySignIn,
  agyProbeEnv,
  agySignedOutHere,
  agyTokenFile,
  isAgyProgram,
} from "../src/agy-guard.ts";
import {
  noticeAgySignedOut,
  noticeBookPath,
  signedOutLine,
} from "../src/agy-notice.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "fc-agyguard-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("agy guard", () => {
  test("signed out means no worker sign-in file under the home", () => {
    expect(agySignedOutHere(dir)).toBe(true);
    const f = agyTokenFile(dir);
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, "{}");
    expect(agySignedOutHere(dir)).toBe(false);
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

  test("the probe environment has no browser", () => {
    const e = agyProbeEnv({ PATH: "/bin", BROWSER: "chrome" });
    expect(e.BROWSER).not.toBe("chrome");
    expect(e.PATH).toBe("/bin");
  });
});

// Not on Windows: the stand-in for agy is a #!/bin/sh script.
describe.skipIf(process.platform === "win32")("probeProgram with agy", () => {
  test("refused: signed out, `agy models` is not started (the stand-in leaves a mark if it runs)", () => {
    const home = join(dir, "home");
    mkdirSync(home);
    const mark = join(dir, "started");
    const sh = join(dir, "agy");
    writeFileSync(sh, `#!/bin/sh\ntouch '${mark}'\necho "id\tname"\n`);
    chmodSync(sh, 0o755);
    const was = process.env.HOME;
    process.env.HOME = home;
    try {
      expect(probeProgram([sh, "models"])).toBeNull();
      expect(existsSync(mark)).toBe(false);
      // Help still reads: it never signs in.
      expect(probeProgram([sh, "--help"])).not.toBeNull();
      expect(existsSync(mark)).toBe(true);
    } finally {
      process.env.HOME = was;
    }
  });

  test("allowed: signed in, agy models runs with no stdin and no browser", () => {
    const home = join(dir, "home");
    const f = agyTokenFile(home);
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, "{}");
    const sh = join(dir, "agy");
    writeFileSync(
      sh,
      '#!/bin/sh\nif [ -t 0 ]; then echo STDIN-IS-TTY; fi\nread x && echo "STDIN-OPEN"\necho "BROWSER=$BROWSER"\n',
    );
    chmodSync(sh, 0o755);
    const was = process.env.HOME;
    process.env.HOME = home;
    try {
      const out = probeProgram([sh, "models", "--t185"]) ?? "";
      expect(out).not.toContain("STDIN");
      expect(out).not.toContain("BROWSER=chrome");
      expect(out).toContain("BROWSER=");
    } finally {
      process.env.HOME = was;
    }
  });
});

describe("one chat line per machine per day", () => {
  const at = (iso: string) => new Date(iso);

  test("names the machine and the exact steps", () => {
    const line = signedOutLine("rog");
    expect(line).toContain("rog");
    expect(line).toContain("fleetctl signin antigravity");
    expect(line).toContain("fleetctl signin antigravity --code <code>");
    expect(line).toContain("open the link");
  });

  test("posts once a day for a machine, again the next day, and per machine", async () => {
    const lines: string[] = [];
    const post = async (l: string) => {
      lines.push(l);
    };
    expect(
      await noticeAgySignedOut(dir, "rog", at("2026-12-20T08:00:00Z"), post),
    ).toBe(true);
    expect(
      await noticeAgySignedOut(dir, "rog", at("2026-12-20T20:00:00Z"), post),
    ).toBe(false);
    expect(
      await noticeAgySignedOut(dir, "pc", at("2026-12-20T20:00:00Z"), post),
    ).toBe(true);
    expect(
      await noticeAgySignedOut(dir, "rog", at("2026-12-21T00:01:00Z"), post),
    ).toBe(true);
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain("rog");
    expect(lines[1]).toContain("pc");
  });

  test("a failed post is not recorded, so the next check tries again", async () => {
    await expect(
      noticeAgySignedOut(dir, "rog", at("2026-12-20T08:00:00Z"), async () => {
        throw new Error("chat down");
      }),
    ).rejects.toThrow("chat down");
    expect(existsSync(noticeBookPath(dir))).toBe(false);
    const lines: string[] = [];
    expect(
      await noticeAgySignedOut(
        dir,
        "rog",
        at("2026-12-20T08:05:00Z"),
        async (l) => {
          lines.push(l);
        },
      ),
    ).toBe(true);
  });
});
