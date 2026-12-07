// Task P2.SS1.SH1.T73: every agent shows its machine, harness and model.
import { describe, expect, it } from "bun:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Terminal } from "../src/herdr/types.ts";
import { agentTerminals } from "../src/screen-terminals.ts";
import "./herdr-mod-mock.ts";

interface Tags {
  harness: string;
  model: string;
}
const lib = (await import(
  pathToFileURL(join(import.meta.dir, "..", "mods", "fleet-view", "lib.js"))
    .href
)) as {
  machineShort: (m: string | null, os?: string, here?: string[]) => string;
  harnessTags: (rec: Record<string, unknown>) => Tags | null;
};

const terminal = (over: Record<string, unknown>) =>
  ({
    address: "prince-desktop/t147",
    state: "live",
    cwd: "/w",
    argv: [],
    labels: { "fleet.role": "commander" },
    ...over,
  }) as unknown as Terminal;

describe("machine tags", () => {
  it("names every fleet machine, from another machine and from itself", () => {
    const tag = (m: string) => lib.machineShort(m, "macos", []);
    expect(tag("rog")).toBe("ROG");
    expect(tag("prince-desktop")).toBe("PC");
    expect(tag("macstudios-mac-studio")).toBe("Mac");
    expect(tag("fc-ubuntu")).toBe("Ubuntu");
    expect(tag("fc-ubuntu-x64")).toBe("Ubuntu x64");
    expect(tag("fc-arch")).toBe("Arch");
    const rog = ["LAPTOP-TP0NNL4L", "LAPTOP-TP0NNL4L"];
    expect(lib.machineShort(null, "windows", rog)).toBe("ROG");
    expect(lib.machineShort(null, "windows", ["windows", "PC-1"])).toBe("PC");
  });
});

describe("harness and model tags", () => {
  it("reads the model and harness of a dispatched agent on any machine", () => {
    const [agy, labelled] = agentTerminals(
      [
        terminal({
          argv: ["agy", "--model", "gemini-4-neon-high", "-i", "brief"],
          labels: {
            "fleet.role": "commander",
            "fleet.class": "antigravity",
          },
        }),
        terminal({
          address: "t2",
          argv: ["pwsh.exe", "-NoExit"],
          labels: {
            "fleet.role": "commander",
            "fleet.class": "claude-code",
            "fleet.model": "claude-opus-5-5",
          },
        }),
      ],
      [],
    );
    expect(lib.harnessTags({ ...agy })).toMatchObject({
      harness: "Antigravity",
      model: "Gemini 4 Neon",
    });
    expect(lib.harnessTags({ ...labelled })).toMatchObject({
      harness: "Claude Code",
      model: "Opus 5.5",
    });
  });

  it("says OmniRoute, local and default model", () => {
    expect(
      lib.harnessTags({
        harness: "opencode",
        model: "starfleet/omlx/Qwen3-Coder-30B",
        route: "starfleet",
      }),
    ).toMatchObject({
      harness: "OpenCode · OmniRoute",
      model: "Qwen3-Coder-30B",
    });
    expect(
      lib.harnessTags({ harness: "codex", model: "q3", route: "local" }),
    ).toMatchObject({ harness: "Codex · local" });
    expect(lib.harnessTags({ class: "claude-code" })?.model).toBe(
      "default model",
    );
    expect(lib.harnessTags({ app: "zsh" })).toBeNull();
  });
});
