// Path rewriting for teleport (task P16.SS3.SH1.T1): Mac to Windows, Windows to Mac, and
// Windows to Windows (PC to ROG), for the Claude project folder and the Codex rollout.
import { describe, expect, test } from "bun:test";
import {
  type BerthMove,
  claudeProjectFolder,
  projectFolders,
  rewriteBerthPaths,
  rewriteSessionText,
} from "../src/teleport-paths.ts";

const MAC = "/Volumes/Work/GitHub/FleetCommand/.fleet/spacedock/cmd-T1";
const PC = String.raw`W:\Code\Github\FleetCommand\.fleet\spacedock\cmd-T1`;
const ROG = String.raw`D:\GitHub\FleetCommand\.fleet\spacedock\cmd-T1`;

const macToPc: BerthMove = {
  from: MAC,
  fromPlatform: "darwin",
  to: PC,
  toPlatform: "win32",
};
const pcToMac: BerthMove = {
  from: PC,
  fromPlatform: "win32",
  to: MAC,
  toPlatform: "darwin",
};
const pcToRog: BerthMove = {
  from: PC,
  fromPlatform: "win32",
  to: ROG,
  toPlatform: "win32",
};

describe("claudeProjectFolder", () => {
  test("is the cwd with every non-alphanumeric as a dash, as Claude Code names it", () => {
    expect(claudeProjectFolder(PC)).toBe(
      "W--Code-Github-FleetCommand--fleet-spacedock-cmd-T1",
    );
    expect(claudeProjectFolder(MAC)).toBe(
      "-Volumes-Work-GitHub-FleetCommand--fleet-spacedock-cmd-T1",
    );
  });

  test("projectFolders names both sides of a move", () => {
    expect(projectFolders(macToPc)).toEqual({
      from: "-Volumes-Work-GitHub-FleetCommand--fleet-spacedock-cmd-T1",
      to: "W--Code-Github-FleetCommand--fleet-spacedock-cmd-T1",
    });
  });
});

describe("rewriteBerthPaths: Mac to Windows", () => {
  test("the Berth and a file under it take the Windows Berth and backslashes", () => {
    expect(rewriteBerthPaths(MAC, macToPc)).toBe(PC);
    expect(rewriteBerthPaths(`${MAC}/src/teleport.ts`, macToPc)).toBe(
      `${PC}\\src\\teleport.ts`,
    );
  });

  test("paths inside a command line are rewritten, the rest of the line is kept", () => {
    expect(
      rewriteBerthPaths(`cd ${MAC} && bun test ${MAC}/test/a.test.ts`, macToPc),
    ).toBe(`cd ${PC} && bun test ${PC}\\test\\a.test.ts`);
  });

  test("escaped text gets JSON's two-character backslash", () => {
    expect(rewriteBerthPaths(`"${MAC}/src"`, macToPc, { raw: true })).toBe(
      `"W:\\\\Code\\\\Github\\\\FleetCommand\\\\.fleet\\\\spacedock\\\\cmd-T1\\\\src"`,
    );
  });

  test("a longer name that only starts the same is never touched", () => {
    const other = `${MAC}0/src/a.ts`;
    expect(rewriteBerthPaths(other, macToPc)).toBe(other);
    const dotted = `${MAC}.bak/src`;
    expect(rewriteBerthPaths(dotted, macToPc)).toBe(dotted);
  });

  test("other paths on the Mac are left alone", () => {
    const s = "/Volumes/Work/.claude/settings.json and /tmp/x";
    expect(rewriteBerthPaths(s, macToPc)).toBe(s);
  });
});

describe("rewriteBerthPaths: Windows to Mac", () => {
  test("backslashes, forward slashes and a lower-case drive all reach the Mac Berth", () => {
    expect(rewriteBerthPaths(PC, pcToMac)).toBe(MAC);
    expect(rewriteBerthPaths(`${PC}\\src\\a.ts`, pcToMac)).toBe(
      `${MAC}/src/a.ts`,
    );
    expect(
      rewriteBerthPaths(
        "w:/code/github/fleetcommand/.fleet/spacedock/cmd-T1/src/a.ts",
        pcToMac,
      ),
    ).toBe(`${MAC}/src/a.ts`);
  });

  test("Git Bash's /w/... form is rewritten too", () => {
    expect(
      rewriteBerthPaths(
        "cd /w/Code/Github/FleetCommand/.fleet/spacedock/cmd-T1/src && ls",
        pcToMac,
      ),
    ).toBe(`cd ${MAC}/src && ls`);
  });

  test("escaped backslashes become single slashes", () => {
    const escaped = PC.replace(/\\/g, "\\\\");
    expect(
      rewriteBerthPaths(`"${escaped}\\\\src"`, pcToMac, { raw: true }),
    ).toBe(`"${MAC}/src"`);
  });

  test("cmd-T10 is not cmd-T1", () => {
    const s = `${PC}0\\src`;
    expect(rewriteBerthPaths(s, pcToMac)).toBe(s);
  });
});

describe("rewriteBerthPaths: Windows to Windows (PC to ROG)", () => {
  test("the drive and root change; separators are kept as written", () => {
    expect(rewriteBerthPaths(`${PC}\\src\\a.ts`, pcToRog)).toBe(
      `${ROG}\\src\\a.ts`,
    );
    expect(
      rewriteBerthPaths(
        "W:/Code/Github/FleetCommand/.fleet/spacedock/cmd-T1/src",
        pcToRog,
      ),
    ).toBe("D:/GitHub/FleetCommand/.fleet/spacedock/cmd-T1/src");
  });
});

// A Claude Code transcript: cwd at the top level, a path inside a tool call, the project folder
// inside tool output.
function claudeLines(berth: string, sep: string, folder: string): string {
  return [
    JSON.stringify({
      type: "user",
      cwd: berth,
      sessionId: "s-1",
      message: { role: "user", content: "go" },
    }),
    JSON.stringify({
      type: "assistant",
      cwd: berth,
      message: {
        id: "m1",
        content: [
          {
            type: "tool_use",
            name: "Read",
            input: { file_path: `${berth}${sep}src${sep}teleport.ts` },
          },
        ],
        usage: { input_tokens: 12, output_tokens: 3 },
      },
    }),
    JSON.stringify({
      type: "user",
      cwd: berth,
      message: {
        content: [
          {
            type: "tool_result",
            content: `memory at ~/.claude/projects/${folder}/memory`,
          },
        ],
      },
    }),
    "",
  ].join("\n");
}

describe("rewriteSessionText: a Claude Code session", () => {
  test("Mac to Windows: cwd, tool paths and the project folder name all move", () => {
    const f = projectFolders(macToPc);
    const r = rewriteSessionText(claudeLines(MAC, "/", f.from), macToPc);
    expect(r.text).toBe(claudeLines(PC, "\\", f.to));
    expect(r.changed).toBe(3);
    expect(r.rawLines).toBe(0);
  });

  test("Windows to Mac: the same, the other way", () => {
    const f = projectFolders(pcToMac);
    const r = rewriteSessionText(claudeLines(PC, "\\", f.from), pcToMac);
    expect(r.text).toBe(claudeLines(MAC, "/", f.to));
    expect(r.changed).toBe(3);
  });

  test("a round trip Mac to Windows to Mac gives the file back", () => {
    const f = projectFolders(macToPc);
    const start = claudeLines(MAC, "/", f.from);
    const there = rewriteSessionText(start, macToPc).text;
    expect(rewriteSessionText(there, pcToMac).text).toBe(start);
  });

  test("lines with nothing to move are kept byte for byte, CRLF included", () => {
    const line = JSON.stringify({ type: "summary", summary: "nothing here" });
    const r = rewriteSessionText(`${line}\r\n${line}\r\n`, macToPc);
    expect(r.text).toBe(`${line}\r\n${line}\r\n`);
    expect(r.changed).toBe(0);
  });

  test("a line that does not read back exactly (a huge number) is rewritten in its raw text", () => {
    const escaped = PC.replace(/\\/g, "\\\\");
    const line = `{"n":12345678901234567890,"cwd":"${escaped}\\\\src"}`;
    const r = rewriteSessionText(line, pcToMac);
    expect(r.text).toBe(`{"n":12345678901234567890,"cwd":"${MAC}/src"}`);
    expect(r.rawLines).toBe(1);
  });

  test("Mac to Windows raw lines stay valid JSON", () => {
    const line = `{"n":12345678901234567890,"cwd":"${MAC}/src"}`;
    const r = rewriteSessionText(line, macToPc);
    expect((JSON.parse(r.text) as { cwd: string }).cwd).toBe(`${PC}\\src`);
  });
});

describe("rewriteSessionText: a Codex rollout", () => {
  const rollout = (berth: string, sep: string) =>
    [
      JSON.stringify({
        timestamp: "2026-12-18T10:00:00Z",
        type: "session_meta",
        payload: { id: "0199-abc", cwd: berth, originator: "codex_cli_rs" },
      }),
      JSON.stringify({
        type: "response_item",
        payload: {
          type: "function_call",
          arguments: JSON.stringify({
            command: ["bash", "-lc", "ls"],
            workdir: `${berth}${sep}src`,
          }),
        },
      }),
      JSON.stringify({
        type: "event_msg",
        payload: { type: "agent_message", message: "done" },
      }),
    ].join("\n");

  test("Mac to Windows: session_meta's cwd and a workdir inside nested JSON move", () => {
    const r = rewriteSessionText(rollout(MAC, "/"), macToPc);
    const [meta, call] = r.text
      .split("\n")
      .map((l) => JSON.parse(l) as Record<string, any>);
    expect(meta?.payload.cwd).toBe(PC);
    // The nested JSON arguments still parse after the rewrite.
    expect(JSON.parse(call?.payload.arguments).workdir).toBe(`${PC}\\src`);
  });

  test("Windows to Mac: the same, the other way", () => {
    const r = rewriteSessionText(rollout(PC, "\\"), pcToMac);
    expect(r.text).toBe(rollout(MAC, "/"));
  });
});
