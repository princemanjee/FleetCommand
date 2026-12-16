// P4.SS1.SH1.T19: REA's own checkout (rea-tool) and the analyses it offers. A stand-in REA clone
// in a temporary folder; the real clone is never read and nothing runs.
import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runAssimilationCommand } from "../src/assimilation-cli.ts";
import { renderBrief } from "../src/brief.ts";
import { type Runner, reaLines, reaStatus } from "../src/rea.ts";
import {
  classifyArtifact,
  findReaTool,
  reaAnalysesFor,
  reaToolCandidates,
  reaToolLines,
} from "../src/rea-tool.ts";

const base = mkdtempSync(join(tmpdir(), "fleetctl-rea-tool-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));

/** A stand-in REA clone: package.json, LICENSE, optional dist and submodule content. */
function standIn(
  name: string,
  o: { unblob?: boolean; wakaru?: boolean; built?: boolean; pkg?: string } = {},
): string {
  const dir = join(base, name);
  mkdirSync(join(dir, "third_party", "unblob"), { recursive: true });
  mkdirSync(join(dir, "third_party", "wakaru"), { recursive: true });
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({
      name: o.pkg ?? "rea-agents",
      version: "6.9.0",
      license: "MIT",
    }),
  );
  if (o.built !== false) mkdirSync(join(dir, "dist"));
  if (o.unblob !== false) writeFileSync(join(dir, "third_party/unblob/x"), "");
  if (o.wakaru === true) writeFileSync(join(dir, "third_party/wakaru/x"), "");
  return dir;
}

describe("finding the rea-tool clone", () => {
  it("reads a clone named by FLEETCTL_REA_TOOL", () => {
    const dir = standIn("a", { wakaru: true });
    const t = findReaTool({ env: { FLEETCTL_REA_TOOL: dir }, home: base });
    expect(t).toEqual({
      path: dir,
      version: "6.9.0",
      license: "MIT",
      built: true,
      submodules: { unblob: true, wakaru: true },
    });
  });

  it("finds it in the usual place under home and names a missing submodule", () => {
    const home = join(base, "home");
    const dir = join(home, "Code", "GitHub", "rea-tool");
    mkdirSync(join(dir, "third_party", "unblob"), { recursive: true });
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "rea-agents", version: "6.5.0" }),
    );
    const t = findReaTool({ env: {}, home, platform: "linux" });
    expect(t?.path).toBe(dir);
    expect(t?.built).toBe(false);
    expect(reaToolLines(t).join("\n")).toContain("not built");
    expect(reaToolLines(t).join("\n")).toContain(
      "unblob, wakaru not checked out",
    );
  });

  it("ignores a folder that is not REA, and says so when none is found", () => {
    const dir = standIn("other", { pkg: "something-else" });
    expect(
      findReaTool({
        env: { FLEETCTL_REA_TOOL: dir },
        home: join(base, "none"),
        platform: "linux",
      }),
    ).toBeNull();
    expect(reaToolLines(null)[0]).toContain("none found");
  });

  it("looks on W: on Windows, and nowhere when switched off", () => {
    expect(
      reaToolCandidates({ env: {}, home: "/h", platform: "win32" }),
    ).toContain("W:\\Code\\Github\\rea-tool");
    expect(reaToolCandidates({ env: { FLEETCTL_NO_REA_TOOL: "1" } })).toEqual(
      [],
    );
  });

  it("shows in doctor's REA lines", () => {
    const dir = standIn("b", { wakaru: true });
    const run: Runner = () => null;
    const s = {
      ...reaStatus(run, "linux"),
      tool: findReaTool({ env: { FLEETCTL_REA_TOOL: dir } }),
    };
    expect(reaLines(s).some((l) => l.startsWith(`REA checkout: ${dir}`))).toBe(
      true,
    );
  });
});

describe("the analyses REA offers", () => {
  it("classifies by name", () => {
    expect(classifyArtifact("/x/app.asar")).toBe("javascript-app");
    expect(classifyArtifact("/x/App.app/")).toBe("native");
    expect(classifyArtifact("C:\\p\\tool.exe")).toBe("native");
    expect(classifyArtifact("/x/app.apk")).toBe("android");
    expect(classifyArtifact("/x/router.bin")).toBe("firmware");
    expect(classifyArtifact("/x/main.min.js")).toBe("js-bundle");
    expect(classifyArtifact("https://example.com/")).toBe("web");
    expect(classifyArtifact("/Applications/Notes")).toBe("javascript-app");
    expect(classifyArtifact("/x/thing.weird")).toBe("unknown");
  });

  it("names REA's own commands with the path in them", () => {
    const ids = (p: string) => reaAnalysesFor(p).map((a) => a.id);
    expect(ids("/x/app.asar")).toContain("analyze-javascript-application");
    expect(ids("/x/main.js")).toContain("recover-javascript-sources");
    expect(ids("/x/a.dll")).toContain("inspect-managed");
    expect(reaAnalysesFor("/x/fw.bin")[0]?.command).toBe(
      "rea inspect-artifact /x/fw.bin --json",
    );
    expect(ids("/x/odd.weird")).toEqual(["inspect-artifact"]);
  });
});

describe("where assimilation uses it", () => {
  it("`assimilation tools` prints the clone and each path's analyses", async () => {
    const out: string[] = [];
    const code = await runAssimilationCommand(
      ["tools", "--json", "/x/app.asar"],
      { out: (l) => out.push(l), err: () => {}, here: "pc" },
    );
    expect(code).toBe(0);
    const j = JSON.parse(out.join(""));
    expect(j.offers[0].kind).toBe("javascript-app");
    expect(j.offers[0].analyses[0].id).toBe("analyze-javascript-application");
    expect(j.tool).toBeNull(); // the test preload switches the look-up off
  });

  it("a Scan's brief lists the analyses for its Species' program", () => {
    const item = {
      id: "T1",
      level: "task",
      parent: null,
      title: "Scan notes",
      status: "todo",
      desc: "",
      created: "2026-12-12T00:00:00Z",
      kind: "rea",
      program: "/Applications/Notes.app",
      feature: "search",
      findings: "docs/assimilations/a/findings-notes.md",
    };
    const text = renderBrief({
      kind: "build",
      plan: { items: [item] } as never,
      item: item as never,
      charter: {
        berth: { location: ".fleet/spacedock" },
        ship: { default_class: "claude-code" },
        merge: { policy: "fast-forward" },
        routes: {},
      } as never,
    });
    expect(text).toContain(
      "REA offers these analyses for /Applications/Notes.app",
    );
    expect(text).toContain(
      "rea analyze /Applications/Notes.app --provider ghidra --json",
    );
  });
});
