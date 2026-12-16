// Task P10.SS1.SH1.T79: the environment a landing's push gets. On a Mac a landing started from a
// session outside the GUI login (ssh, fleetctl exec) cannot read the login Keychain, where gh keeps
// its token, so the push is run again in the user's own GUI launchd domain.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type LandPushOptions, landingPush } from "../src/land-push.ts";

const NO_USERNAME =
  "fatal: could not read Username for 'https://github.com': terminal prompts disabled";

interface Call {
  cmd: string;
  args: string[];
  env?: Record<string, string>;
}

/**
 * A stand-in for git and launchctl. `first` is what the direct push answers; `job` is what the
 * push run by launchd answers (undefined: it never finishes; "refused": no GUI domain to load into).
 */
function machine(
  first: { code: number; output: string },
  job?: { code: number; output: string } | "refused",
) {
  const calls: Call[] = [];
  const seen: { plist?: string; dir?: string } = {};
  const run: LandPushOptions["run"] = async (cmd, args, o) => {
    calls.push({ cmd, args, env: o.env });
    if (cmd === "git") return first;
    if (cmd === "launchctl" && args[0] === "bootstrap") {
      if (job === "refused")
        return {
          code: 125,
          output: "Bootstrap failed: 125: Domain does not support it",
        };
      const file = args[2] as string;
      seen.plist = readFileSync(file, "utf8");
      seen.dir = dirname(file);
      if (job !== undefined) {
        writeFileSync(join(seen.dir, "out"), job.output);
        writeFileSync(join(seen.dir, "code"), `${job.code}\n`);
      }
    }
    return { code: 0, output: "" };
  };
  return { calls, seen, run };
}

const opts = (
  run: LandPushOptions["run"],
  extra: Partial<LandPushOptions> = {},
): LandPushOptions => ({
  run,
  platform: "darwin",
  env: {
    HOME: "/someones-home",
    USER: "someone",
    PATH: "/opt/homebrew/bin:/usr/bin",
    OMNIROUTE_API_KEY: "not-for-the-job",
    GH_TOKEN: "not-for-the-job-either",
  },
  uid: 501,
  userHome: "/someones-home",
  tmp: mkdtempSync(join(tmpdir(), "fleetctl-landpush-")),
  timeoutMs: 400,
  pollMs: 10,
  ...extra,
});

describe("the environment the landing push gets", () => {
  test("it never prompts, and a push that works is run once, directly", async () => {
    const m = machine({ code: 0, output: "" });
    const r = await landingPush("/repo", "main", opts(m.run));
    expect(r.code).toBe(0);
    expect(m.calls).toEqual([
      {
        cmd: "git",
        args: ["push", "--quiet", "origin", "refs/heads/main:refs/heads/main"],
        env: { GIT_TERMINAL_PROMPT: "0" },
      },
    ]);
  });

  test("a process with no HOME gets the user's, so git reads ~/.gitconfig", async () => {
    const m = machine({ code: 0, output: "" });
    await landingPush(
      "/repo",
      "main",
      opts(m.run, { env: { PATH: "/usr/bin" } }),
    );
    expect(m.calls[0]?.env).toEqual({
      GIT_TERMINAL_PROMPT: "0",
      HOME: "/someones-home",
    });
  });

  test("on a Mac, a push with no credentials runs again in the user's GUI domain", async () => {
    const m = machine(
      { code: 128, output: NO_USERNAME },
      { code: 0, output: "" },
    );
    const o = opts(m.run);
    const r = await landingPush("/repo & co", "main", o);
    expect(r.code).toBe(0);
    const [boot, out] = [m.calls[1], m.calls.at(-1)];
    expect(boot?.args.slice(0, 2)).toEqual(["bootstrap", "gui/501"]);
    expect(out?.args[0]).toBe("bootout");
    expect(out?.args[1]).toStartWith("gui/501/com.fleetcommand.land-push.");
    const plist = m.seen.plist as string;
    expect(plist).toContain("<string>/repo &amp; co</string>");
    for (const a of [
      "git",
      "push",
      "--quiet",
      "origin",
      "refs/heads/main:refs/heads/main",
    ])
      expect(plist).toContain(`<string>${a}</string>`);
    expect(plist).toContain("<key>HOME</key><string>/someones-home</string>");
    expect(plist).toContain(
      "<key>PATH</key><string>/opt/homebrew/bin:/usr/bin</string>",
    );
    expect(plist).toContain("<key>GIT_TERMINAL_PROMPT</key><string>0</string>");
    // Only the named variables are written into the job: no key or token of this process.
    expect(plist).not.toContain("not-for-the-job");
    expect(plist).not.toContain("OMNIROUTE_API_KEY");
    expect(plist).not.toContain("GH_TOKEN");
    expect(existsSync(m.seen.dir as string)).toBe(false);
  });

  test("a push the GUI domain cannot make either fails with what git said there", async () => {
    const m = machine(
      { code: 128, output: NO_USERNAME },
      { code: 128, output: "remote: Repository not found." },
    );
    const r = await landingPush("/repo", "main", opts(m.run));
    expect(r.code).toBe(128);
    expect(r.output).toContain("Repository not found");
  });

  test("with nobody logged in, the first error stands and says so", async () => {
    const m = machine({ code: 128, output: NO_USERNAME }, "refused");
    const r = await landingPush("/repo", "main", opts(m.run));
    expect(r.code).toBe(128);
    expect(r.output).toContain("could not read Username");
    expect(r.output).toContain("log in to this Mac");
  });

  test("a job that never finishes is unloaded and reported as timed out", async () => {
    const m = machine({ code: 128, output: NO_USERNAME });
    const r = await landingPush("/repo", "main", opts(m.run));
    expect(r.code).not.toBe(0);
    expect(r.output).toContain("timed out");
    expect(m.calls.at(-1)?.args[0]).toBe("bootout");
    expect(existsSync(m.seen.dir as string)).toBe(false);
  });

  test("any other failure, and any other system, is not retried", async () => {
    const rejected = machine({ code: 1, output: "! [rejected] main -> main" });
    expect((await landingPush("/r", "main", opts(rejected.run))).code).toBe(1);
    expect(rejected.calls).toHaveLength(1);
    const linux = machine({ code: 128, output: NO_USERNAME });
    await landingPush("/r", "main", opts(linux.run, { platform: "linux" }));
    expect(linux.calls).toHaveLength(1);
  });

  test("a password in a remote address is never part of the output", async () => {
    const m = machine({
      code: 1,
      output: "error: failed to push to https://bot:hunter2@example.invalid/x",
    });
    const r = await landingPush("/r", "main", opts(m.run));
    expect(r.output).not.toContain("hunter2");
    expect(r.output).toContain("https://***@example.invalid/x");
  });
});
