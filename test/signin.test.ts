// `fleetctl signin antigravity` (task P10.SS1.SH1.T229): it reads the owner's own sign-in from his store and
// never starts agy, a sign-in or a browser. Task P10.SS1.SH1.T96's sign-in flow (agy started in a terminal,
// Google's link, `--code`) is gone: the owner signs in by running agy himself, once.
import { describe, expect, test } from "bun:test";
import type { AgyStoreCheck } from "../src/agy-store.ts";
import { runSigninCommand, SIGNIN_USAGE } from "../src/signin.ts";

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    o: { out: (l: string) => out.push(l), err: (l: string) => err.push(l) },
  };
}

const store = (state: AgyStoreCheck["state"]): (() => AgyStoreCheck) => {
  return () => ({
    state,
    direct: state === "signed-in",
    store: "the login Keychain",
    detail: `stand-in: ${state}`,
  });
};

describe("fleetctl signin antigravity", () => {
  test("signed in: says so from the owner's store and exits 0", async () => {
    const c = capture();
    const code = await runSigninCommand(["antigravity", "--check", "--json"], {
      ...c.o,
      check: store("signed-in"),
    });
    expect(code).toBe(0);
    const j = JSON.parse(c.out.at(-1) as string);
    expect(j).toMatchObject({
      class: "antigravity",
      signedIn: true,
      state: "signed-in",
      store: "the login Keychain",
    });
  });

  test("signed out only when the store says so: exit 1, and the way to fix it is the owner's own agy", async () => {
    const c = capture();
    const code = await runSigninCommand(["antigravity", "--check"], {
      ...c.o,
      check: store("signed-out"),
    });
    expect(code).toBe(1);
    expect(c.out.join("\n")).toMatch(/run agy in a terminal/);
    // No FleetCommand sign-in is offered: it never signs in.
    expect(c.out.join("\n")).not.toMatch(/--code|open the link/);
  });

  test("a store that cannot be read from here is unknown, not signed out (exit 2)", async () => {
    const c = capture();
    const code = await runSigninCommand(["antigravity", "--check", "--json"], {
      ...c.o,
      check: store("unknown"),
    });
    expect(code).toBe(2);
    const j = JSON.parse(c.out.at(-1) as string);
    expect(j.state).toBe("unknown");
    expect(j.signedIn).toBe(false);
  });

  test("without --check it only checks too: no sign-in is started", async () => {
    const c = capture();
    const code = await runSigninCommand(["antigravity"], {
      ...c.o,
      check: store("signed-in"),
    });
    expect(code).toBe(0);
    expect(c.out.join("\n")).toMatch(/never signs in/);
  });

  test("--code is refused: FleetCommand never types a sign-in code", async () => {
    const c = capture();
    let checked = false;
    const code = await runSigninCommand(["antigravity", "--code", "abc"], {
      ...c.o,
      check: () => {
        checked = true;
        return store("signed-in")();
      },
    });
    expect(code).toBe(1);
    expect(c.err.join("\n")).toMatch(/never signs in/);
    expect(checked).toBe(false);
  });

  test("names its usage without a class, and refuses a class it does not know", async () => {
    const a = capture();
    expect(await runSigninCommand([], a.o)).toBe(1);
    expect(a.err).toEqual([SIGNIN_USAGE]);
    const b = capture();
    expect(await runSigninCommand(["claude-code"], b.o)).toBe(1);
    expect(b.err[0]).toContain('no sign-in check for "claude-code"');
  });
});
