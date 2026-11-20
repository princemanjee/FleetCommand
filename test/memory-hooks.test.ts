// Plan task 90: harness memory hooks, installed into scratch settings files only.
import { afterAll, describe, expect, test } from "bun:test";
import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/cli.ts";
import {
  hookArgv,
  HookError,
  installedHooks,
  installHooks,
} from "../src/memory-hooks.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-mh-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const hub = "http://127.0.0.1:8765";

describe("memory hooks", () => {
  test("claude-code: three direct hooks, no bash, hub and agent in env", () => {
    const file = join(base, "claude.json");
    writeFileSync(
      file,
      JSON.stringify({
        theme: "dark",
        hooks: {
          Stop: [{ hooks: [{ type: "command", command: "echo mine" }] }],
        },
      }),
    );
    const r = installHooks({
      harness: "claude-code",
      file,
      hub,
      agent: "cmd-1",
    });
    const doc = JSON.parse(readFileSync(file, "utf8"));
    expect(doc.theme).toBe("dark");
    expect(doc.env.MEMPALACE_HUB_URL).toBe(hub);
    expect(doc.env.MEMPALACE_AGENT_NAME).toBe("cmd-1");
    expect(doc.hooks.Stop).toHaveLength(2);
    expect(r.events).toEqual(["SessionStart", "Stop", "PreCompact"]);
    for (const c of installedHooks(file)) {
      expect(c.startsWith("mempalace hook run ")).toBe(true);
      expect(c).not.toMatch(/bash|\.sh\b/);
    }
    expect(installedHooks(file)).toContain(
      "mempalace hook run --hook stop --harness claude-code",
    );
  });

  test("second install changes nothing", () => {
    const file = join(base, "codex.json");
    installHooks({ harness: "codex", file, hub });
    const first = readFileSync(file, "utf8");
    installHooks({ harness: "codex", file, hub });
    expect(readFileSync(file, "utf8")).toBe(first);
    expect(installedHooks(file)).toHaveLength(3);
    expect(hookArgv("codex", "stop")).toEqual([
      "mempalace",
      "hook",
      "run",
      "--hook",
      "stop",
      "--harness",
      "codex",
    ]);
  });

  test("no hub and an unreadable file are refused", () => {
    const home = join(base, "emptyhome");
    expect(() =>
      installHooks({ harness: "codex", file: join(base, "x.json"), home }),
    ).toThrow(HookError);
    const bad = join(base, "bad.json");
    writeFileSync(bad, "[1]");
    expect(() => installHooks({ harness: "codex", file: bad, hub })).toThrow(
      HookError,
    );
  });

  test("the command installs", async () => {
    const file = join(base, "cli.json");
    const lines: string[] = [];
    const log = console.log;
    console.log = (l: string) => lines.push(String(l));
    try {
      const code = await main([
        "memory",
        "hooks",
        "install",
        "--harness",
        "claude-code",
        "--file",
        file,
        "--hub",
        hub,
        "--agent",
        "a",
      ]);
      expect(code).toBe(0);
    } finally {
      console.log = log;
    }
    expect(installedHooks(file)).toHaveLength(3);
  });
});
