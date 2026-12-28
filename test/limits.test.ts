// Task P30.SS1.SH1.T120: `fleetctl limits` reads how much of each Claude Code and Codex window is left, from the
// programs' own answers. The programs here are made up: small scripts that answer as the real ones did on 27 Dec 2026.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  claudeLimits,
  codexLimits,
  type Limits,
  readLimits,
  runLimitsCommand,
} from "../src/limits.ts";
import { tryLock } from "../src/publish-lock.ts";

const RESET = "2026-12-30T03:00:00+00:00";
const AS_OF = "2026-12-28T04:37:10.152583+00:00";
const claudeAnswer = (rate: unknown, more: object = {}) => ({
  subtype: "success",
  request_id: "limits",
  response: {
    subscription_type: "max",
    rate_limits_available: true,
    rate_limits: rate,
    ...more,
  },
});
const RATE = {
  five_hour: { utilization: 12, resets_at: "2026-12-28T06:00:00+00:00" },
  seven_day: { utilization: 84, resets_at: RESET },
  model_scoped: [
    {
      display_name: "Fable",
      utilization: 90,
      utilization_precise: 89.2,
      resets_at: RESET,
    },
  ],
  seven_day_breakdown: { as_of: AS_OF },
};

describe("Claude Code's answer (P30.SS1.SH1.T120)", () => {
  it("gives each window as /usage says it, taken when the server says", () => {
    expect(claudeLimits(claudeAnswer(RATE))).toEqual({
      ok: true,
      five_hour: { used: 12, left: 88, resets_at: "2026-12-28T06:00:00.000Z" },
      seven_day: { used: 84, left: 16, resets_at: "2026-12-30T03:00:00.000Z" },
      // 90, the whole number /usage shows, not 89.2
      models: [
        {
          name: "Fable",
          used: 90,
          left: 10,
          resets_at: "2026-12-30T03:00:00.000Z",
        },
      ],
      at: "2026-12-28T04:37:10.152Z",
    });
  });

  it("a session window that is not running is absent, not 100% left", () => {
    const e = claudeLimits(claudeAnswer({ ...RATE, five_hour: null }));
    expect(e.ok && e.five_hour).toBeNull();
  });

  it("an answer with no time says so and is not called new", () => {
    const e = claudeLimits(
      claudeAnswer({ ...RATE, seven_day_breakdown: undefined }),
    );
    expect(e).toMatchObject({ ok: true, at: null, undated: true });
  });

  it("signed out, no figures, an older version: not read, and why", () => {
    const out = claudeLimits(
      claudeAnswer(null, {
        subscription_type: null,
        rate_limits_available: false,
      }),
    );
    expect(out).toMatchObject({ ok: false, signed_out: true });
    const none = claudeLimits(claudeAnswer(null));
    expect(none).toMatchObject({ ok: false });
    expect(none).not.toHaveProperty("signed_out");
    const old = claudeLimits({
      subtype: "error",
      error: "Unsupported control request subtype: get_usage",
    });
    expect(!old.ok && old.err).toContain("Unsupported control request");
    // Windows missing altogether is not a reading either.
    expect(claudeLimits(claudeAnswer({})).ok).toBe(false);
  });
});

describe("Codex's answer (P30.SS1.SH1.T120)", () => {
  const at = new Date("2026-12-28T04:40:00Z");
  const plan = { account: { type: "chatgpt", planType: "plus" } };

  it("gives both windows with their length and reset", () => {
    expect(
      codexLimits(
        { result: plan },
        {
          result: {
            rateLimits: {
              primary: {
                usedPercent: 25,
                windowDurationMins: 300,
                resetsAt: 1798440000,
              },
              secondary: {
                usedPercent: 40,
                windowDurationMins: 10080,
                resetsAt: null,
              },
            },
          },
        },
        at,
      ),
    ).toEqual({
      ok: true,
      primary: {
        used: 25,
        left: 75,
        window_minutes: 300,
        resets_at: new Date(1798440000 * 1000).toISOString(),
      },
      secondary: {
        used: 40,
        left: 60,
        window_minutes: 10080,
        resets_at: null,
      },
      at: at.toISOString(),
    });
  });

  it("an API key has no windows; no account is signed out; an error is told", () => {
    const refused = { error: { message: "chatgpt authentication required" } };
    const key = codexLimits(
      { result: { account: { type: "apiKey" } } },
      refused,
      at,
    );
    expect(!key.ok && key.err).toContain("API key");
    expect(key).not.toHaveProperty("signed_out");
    expect(
      codexLimits(
        { result: { account: null, requiresOpenaiAuth: true } },
        refused,
        at,
      ),
    ).toMatchObject({ ok: false, signed_out: true });
    const e = codexLimits(
      { result: plan },
      { error: { message: "backend away" } },
      at,
    );
    expect(!e.ok && e.err).toContain("backend away");
    expect(
      codexLimits({ result: plan }, { result: { rateLimits: {} } }, at).ok,
    ).toBe(false);
  });
});

describe("fleetctl limits (P30.SS1.SH1.T120)", () => {
  let dir: string;
  let calls: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "fc-limits-read-"));
    calls = join(dir, "calls.txt");
  });
  // On Windows a made-up program that is just ending still holds its folder (EBUSY).
  // The wait must leave the event loop free: only then does the program see its input closed, and end.
  afterEach(async () => {
    for (let i = 0; ; i++)
      try {
        rmSync(dir, { recursive: true, force: true });
        return;
      } catch (e) {
        if (i === 40) throw e;
        await Bun.sleep(100);
      }
  });

  // A program that writes down that it was started, then runs `body` for each line `m` it is given.
  const program = (name: string, body: string) => {
    const file = join(dir, `${name}.ts`);
    writeFileSync(
      file,
      `import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(calls)}, ${JSON.stringify(`${name}\n`)});
const say = (x) => console.log(JSON.stringify(x));
let text = "";
for await (const chunk of process.stdin) {
  text += chunk;
  const lines = text.split("\\n");
  text = lines.pop();
  for (const line of lines) { const m = JSON.parse(line); ${body} }
}
`,
    );
    return [process.execPath, file];
  };
  const claude = () =>
    program(
      "claude",
      `if (m.request?.subtype === "get_usage") { console.log("a line that is not JSON"); say({ type: "system" }); say({ type: "control_response", response: ${JSON.stringify(claudeAnswer(RATE))} }); }`,
    );
  const codex = () =>
    program(
      "codex",
      `if (m.id === 1) say({ id: 1, result: {} });
if (m.method === "account/rateLimits/read") say({ id: m.id, error: { message: "chatgpt authentication required" } });
if (m.method === "account/read") say({ id: m.id, result: { account: { type: "apiKey" } } });`,
    );
  const started = () =>
    existsSync(calls)
      ? readFileSync(calls, "utf8").trim().split("\n").sort()
      : [];

  it("asks both programs, and again only after a minute", async () => {
    const programs = { claude: claude(), codex: codex() };
    const t0 = Date.now();
    const read = (ms: number) =>
      readLimits({ fleetHome: dir, programs, now: () => t0 + ms });
    const a = await read(0);
    expect(a.claude.ok && a.claude.seven_day?.left).toBe(16);
    expect(a.codex.ok).toBe(false);
    expect(await read(59_000)).toEqual(a);
    expect(started()).toEqual(["claude", "codex"]);
    await read(60_000);
    expect(started()).toEqual(["claude", "claude", "codex", "codex"]);
  });

  it("a test never asks the real programs", async () => {
    const r = await readLimits({ fleetHome: dir });
    expect(!r.claude.ok && r.claude.err).toContain("turned off");
    expect(existsSync(join(dir, "limits.json"))).toBe(false);
  });

  it("two at once start one read, and both get its answer", async () => {
    const programs = { claude: claude(), codex: codex() };
    const [a, b] = await Promise.all([
      readLimits({ fleetHome: dir, programs }),
      readLimits({ fleetHome: dir, programs }),
    ]);
    expect(a).toEqual(b);
    expect(started()).toEqual(["claude", "codex"]);
  });

  it("a read that never ends elsewhere is waited for a while only", async () => {
    const free = tryLock(join(dir, "limits.lock"));
    try {
      const r = await readLimits({
        fleetHome: dir,
        programs: { claude: claude(), codex: codex() },
        waitMs: 200,
      });
      expect(!r.claude.ok && r.claude.err).toContain("Another read");
      expect(started()).toEqual([]);
    } finally {
      free?.();
    }
  });

  it("a missing program, a silent one and one that ends at once: not read, and why", async () => {
    const gone = await readLimits({
      fleetHome: dir,
      programs: { claude: null, codex: [join(dir, "nowhere")] },
    });
    expect(!gone.claude.ok && gone.claude.err).toContain("not found");
    expect(gone.codex.ok).toBe(false);
    const quit = join(dir, "quit.ts");
    writeFileSync(
      quit,
      `console.error("error: unknown option '--safe-mode'"); process.exit(1);`,
    );
    const later = Date.now() + 120_000;
    const bad = await readLimits({
      fleetHome: dir,
      programs: {
        claude: [process.execPath, quit],
        codex: program("codex", ""),
      },
      now: () => later,
      timeoutMs: 1500,
    });
    expect(!bad.claude.ok && bad.claude.err).toContain("unknown option");
    expect(!bad.codex.ok && bad.codex.err).toContain("no answer");
  });

  it("prints JSON for the pages and plain lines for a person", async () => {
    const programs = { claude: claude(), codex: codex() };
    const out: string[] = [];
    const o = {
      out: (l: string) => out.push(l),
      err: (l: string) => out.push(`ERR ${l}`),
      fleetHome: dir,
      programs,
      now: () => Date.parse("2026-12-28T04:38:10Z"),
    };
    expect(await runLimitsCommand(["--json"], o)).toBe(0);
    const doc = JSON.parse(out.join("\n")) as Limits;
    expect(doc.claude.ok && doc.claude.at).toBe("2026-12-28T04:37:10.152Z");
    out.length = 0;
    expect(await runLimitsCommand([], o)).toBe(0);
    const text = out.join("\n");
    expect(text).toContain("Claude 5 h: 88% left");
    expect(text).toContain("Claude week: 16% left");
    expect(text).toContain("Claude Fable week: 10% left");
    expect(text).toContain("read 2026-12-28T04:37:10.152Z");
    expect(text).toContain("Codex: not read");
    expect(await runLimitsCommand(["--nope"], o)).toBe(1);
  });
});
