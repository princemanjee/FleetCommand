// Antigravity's sign-in is read from the owner's own store, never from the worker file alone (task P10.SS1.SH1.T229).
import { describe, expect, test } from "bun:test";
import { type StoreDeps, checkAgyStore } from "../src/agy-store.ts";

/** A stand-in for the system tools: each program's answer, by its first two words. */
function deps(
  platform: NodeJS.Platform,
  answers: Record<string, { status: number | null; out?: string }>,
  extra: Partial<StoreDeps> = {},
): StoreDeps & { ran: string[][] } {
  const ran: string[][] = [];
  return {
    platform,
    home: "/Users/owner",
    uid: 501,
    env: {},
    exists: () => false,
    run: (argv) => {
      ran.push(argv);
      const a =
        answers[argv.slice(0, 2).join(" ")] ?? answers[argv[0] as string];
      return { status: a?.status ?? 1, out: a?.out ?? "" };
    },
    ...extra,
    ran,
  };
}

describe("macOS: the login Keychain", () => {
  test("signed in when the item is there and this session reads the Keychain", () => {
    const d = deps("darwin", {
      "security find-generic-password": { status: 0 },
      "security show-keychain-info": { status: 0 },
    });
    const r = checkAgyStore(d);
    expect(r.state).toBe("signed-in");
    expect(r.direct).toBe(true);
    // The item is looked up by name only: never its secret (no -w), so nothing can prompt.
    const find = d.ran.find((a) => a[1] === "find-generic-password") ?? [];
    expect(find).toEqual([
      "security",
      "find-generic-password",
      "-s",
      "gemini",
      "-a",
      "antigravity",
    ]);
    expect(find).not.toContain("-w");
  });

  test("signed in through the owner's desktop session when this one answers error 36", () => {
    const r = checkAgyStore(
      deps("darwin", {
        "security find-generic-password": { status: 0 },
        "security show-keychain-info": { status: 36 },
        "launchctl print": { status: 0 },
      }),
    );
    expect(r.state).toBe("signed-in");
    expect(r.direct).toBe(false);
    expect(r.detail).toMatch(/desktop session/);
  });

  test("unreachable, not signed out, when nobody is at the Mac's desktop", () => {
    const r = checkAgyStore(
      deps("darwin", {
        "security find-generic-password": { status: 0 },
        "security show-keychain-info": { status: 36 },
        "launchctl print": { status: 113 },
      }),
    );
    expect(r.state).toBe("unreachable");
  });

  test("signed out only when the Keychain says the item is not there (44)", () => {
    expect(
      checkAgyStore(
        deps("darwin", { "security find-generic-password": { status: 44 } }),
      ).state,
    ).toBe("signed-out");
    // Any other answer is not evidence of a sign-out.
    expect(
      checkAgyStore(
        deps("darwin", { "security find-generic-password": { status: 51 } }),
      ).state,
    ).toBe("unknown");
  });

  test("the worker file is not evidence either way", () => {
    const r = checkAgyStore(
      deps(
        "darwin",
        { "security find-generic-password": { status: 44 } },
        { exists: () => true },
      ),
    );
    expect(r.state).toBe("signed-out");
  });
});

describe("Windows: Credential Manager", () => {
  const listed = [
    "Currently stored credentials:",
    "",
    "    Target: LegacyGeneric:target=gemini:antigravity",
    "    Type: Generic ",
    "    User: antigravity",
  ].join("\r\n");

  test("signed in when gemini:antigravity is listed", () => {
    const r = checkAgyStore(
      deps("win32", { "cmdkey /list": { status: 0, out: listed } }),
    );
    expect(r.state).toBe("signed-in");
    expect(r.direct).toBe(true);
  });

  test("an ssh logon cannot read the vault: unknown, never signed out", () => {
    const r = checkAgyStore(
      deps(
        "win32",
        {
          "cmdkey /list": {
            status: 0,
            out: "Currently stored credentials:\r\n\r\n* NONE *",
          },
        },
        { env: { SSH_CONNECTION: "10.0.0.5 5 10.0.0.12 22" } },
      ),
    );
    expect(r.state).toBe("unknown");
  });

  test("signed out when the owner's own session lists no such entry", () => {
    const r = checkAgyStore(
      deps("win32", {
        "cmdkey /list": {
          status: 0,
          out: "Currently stored credentials:\r\n\r\n    Target: LegacyGeneric:target=other",
        },
      }),
    );
    expect(r.state).toBe("signed-out");
  });
});

describe("Linux", () => {
  test("the file is only ever evidence of a sign-in; its absence is unknown", () => {
    expect(checkAgyStore(deps("linux", {}, { exists: () => true })).state).toBe(
      "signed-in",
    );
    expect(checkAgyStore(deps("linux", {})).state).toBe("unknown");
  });
});
