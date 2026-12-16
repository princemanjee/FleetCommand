// P10.SS1.SH1.T89: REA's analysis run on a Species where it lives and put into its Scan. REA is faked
// here (a Spawn that records the argv and prints Evidence); nothing runs the real REA or a real Sector.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import "./herdr-mod-mock.ts";
import { locate, reaEvidencePath, reaReportPath } from "../src/assimilation.ts";
import {
  type AssimilationIo,
  runAssimilationCommand,
} from "../src/assimilation-cli.ts";
import { renderBrief } from "../src/brief.ts";
import { parseCharter } from "../src/charter.ts";
import { commission } from "../src/commission.ts";
import { readPlan } from "../src/plan-store.ts";
import {
  DEFAULT_ANALYSIS,
  isReaRunResult,
  pickAnalysis,
  pickRunner,
  ReaRunError,
  reaFindingsMarkdown,
  runReaAnalysis,
  type Spawn,
} from "../src/rea-run.ts";
import type { ReaTool } from "../src/rea-tool.ts";

setDefaultTimeout(60_000);

const tool = (built: boolean): ReaTool => ({
  path: join("W:", "Code", "Github", "rea-tool"),
  version: "6.8.0",
  license: "MIT",
  built,
  submodules: { unblob: true, wakaru: true },
});

const EVIDENCE = {
  evidence_id: "ev_123",
  subject: {
    name: "tool.exe",
    digest: { sha256: "abc" },
    format: "pe",
    architecture: null,
  },
  provider: { name: "REA safe artifact graph provider" },
  operation: "inspect_artifact",
  normalized_result: {
    substeps: [{ operation: "inventory_artifact", status: "completed" }],
  },
  limitations: ["Artifact has no child container entries."],
};

/** A fake REA: records each argv and answers with Evidence, or fails. */
function fakeRea(answer: "evidence" | "fail" | "text" = "evidence") {
  const calls: string[][] = [];
  const spawn: Spawn = (argv) => {
    calls.push(argv);
    if (answer === "fail")
      return { status: 2, stdout: "", stderr: "Ghidra is not installed" };
    if (answer === "text") return { status: 0, stdout: "not json", stderr: "" };
    return { status: 0, stdout: JSON.stringify(EVIDENCE), stderr: "" };
  };
  return { calls, spawn };
}

describe("which REA runs", () => {
  test("a built rea-tool clone is run with node through its own launcher", () => {
    const r = pickRunner(tool(true), "node");
    expect(r.via).toBe("rea-tool");
    expect(r.argv).toEqual([
      "node",
      join(tool(true).path, "scripts", "rea.mjs"),
    ]);
    expect(r.note).toContain("rea-agents 6.8.0, licence MIT");
  });

  test("an unbuilt clone falls back to the installed rea and says why", () => {
    const r = pickRunner(tool(false));
    expect(r).toMatchObject({ argv: ["rea"], via: "installed" });
    expect(r.note).toContain("not built: npm ci && npm run build:cached");
  });

  test("no clone: the installed rea", () => {
    expect(pickRunner(null)).toMatchObject({ argv: ["rea"], via: "installed" });
    expect(pickRunner(null).note).toContain("no rea-tool clone found");
  });
});

describe("which analysis runs", () => {
  test("inspect-artifact by default, for every kind of artifact", () => {
    for (const p of ["/x/a.exe", "/x/b.js", "/x/fw.bin", "/x/app", "/x/c.xyz"])
      expect(pickAnalysis(p).id).toBe(DEFAULT_ANALYSIS);
    expect(pickAnalysis("/x/a.exe").args).toEqual([
      "inspect-artifact",
      "/x/a.exe",
      "--json",
    ]);
  });

  test("a named analysis REA offers for the kind", () => {
    expect(pickAnalysis("/x/a.exe", "analyze-native").args).toEqual([
      "analyze",
      "/x/a.exe",
      "--provider",
      "ghidra",
      "--json",
    ]);
  });

  test("an analysis REA does not offer for the kind is refused, naming the offers", () => {
    expect(() => pickAnalysis("/x/a.exe", "analyze-web")).toThrow(
      /no analysis "analyze-web".*analyze-native, inspect-managed, inspect-artifact/,
    );
  });

  test("an analysis with a word to fill in is not run as is", () => {
    expect(() => pickAnalysis("/x/b.js", "recover-javascript-sources")).toThrow(
      ReaRunError,
    );
  });

  test("a path with spaces stays one argument", () => {
    expect(pickAnalysis("C:/Program Files/x/a.exe").args[1]).toBe(
      "C:/Program Files/x/a.exe",
    );
  });
});

describe("running it", () => {
  test("the runner's argv then the analysis' arguments; Evidence parsed", () => {
    const f = fakeRea();
    const r = runReaAnalysis({
      path: "/x/tool.exe",
      tool: tool(true),
      sector: "pc",
      spawn: f.spawn,
    });
    expect(f.calls).toEqual([
      [
        "node",
        join(tool(true).path, "scripts", "rea.mjs"),
        "inspect-artifact",
        "/x/tool.exe",
        "--json",
      ],
    ]);
    expect(r).toMatchObject({
      ok: true,
      exit: 0,
      via: "rea-tool",
      sector: "pc",
      analysis: "inspect-artifact",
      command: "rea inspect-artifact /x/tool.exe --json",
    });
    expect(r.evidence).toEqual(EVIDENCE);
    expect(isReaRunResult(JSON.parse(JSON.stringify(r)))).toBe(true);
  });

  test("REA's failure is a result, not a throw", () => {
    const r = runReaAnalysis({
      path: "/x/tool.exe",
      tool: null,
      sector: "pc",
      spawn: fakeRea("fail").spawn,
    });
    expect(r).toMatchObject({ ok: false, exit: 2, evidence: null });
    expect(r.stderr).toBe("Ghidra is not installed");
  });

  test("REA's own failure JSON is no Evidence: its reason is kept, the JSON as text", () => {
    const fail = {
      error: "Analysis failed",
      code: "provider_unavailable",
      message: "The selected analysis provider is unavailable.",
    };
    const r = runReaAnalysis({
      path: "/x/tool.exe",
      analysis: "analyze-native",
      tool: null,
      sector: "pc",
      spawn: () => ({ status: 1, stdout: JSON.stringify(fail), stderr: "" }),
    });
    expect(r).toMatchObject({ ok: false, exit: 1, evidence: null });
    expect(r.stderr).toBe(
      "REA: Analysis failed (provider_unavailable): The selected analysis provider is unavailable.",
    );
    expect(JSON.parse(r.text)).toEqual(fail);
  });

  test("output that is not JSON is kept as text and is not ok", () => {
    const r = runReaAnalysis({
      path: "/x/tool.exe",
      tool: null,
      sector: "pc",
      spawn: fakeRea("text").spawn,
    });
    expect(r).toMatchObject({ ok: false, text: "not json" });
  });

  test("the page names the program, the REA used, its facts, limits and licence", () => {
    const r = runReaAnalysis({
      path: "/x/tool.exe",
      tool: tool(true),
      sector: "pc",
      spawn: fakeRea().spawn,
    });
    const md = reaFindingsMarkdown(r, {
      assimilation: "a1",
      species: "tool",
      evidenceFile: "docs/assimilations/a1/rea-tool.json",
    });
    expect(md).toContain("# REA analysis of tool");
    expect(md).toContain("- Program: /x/tool.exe on pc");
    expect(md).toContain("- REA: rea-tool at");
    expect(md).toContain("- SHA-256: abc");
    expect(md).toContain("- inventory_artifact: completed");
    expect(md).toContain("- Artifact has no child container entries.");
    expect(md).toContain("morluto/rea");
    expect(md).toContain("MIT");
    expect(md).toContain("THIRD_PARTY_NOTICES.md");
  });
});

describe("fleetctl assimilation rea", () => {
  const prevFleetHome = process.env.FLEET_HOME;
  const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-t89-")));
  process.env.FLEET_HOME = join(base, "home");
  afterAll(() => {
    if (prevFleetHome === undefined) delete process.env.FLEET_HOME;
    else process.env.FLEET_HOME = prevFleetHome;
    rmSync(base, { recursive: true, force: true });
  });
  const git = (cwd: string, ...a: string[]) => {
    const r = spawnSync("git", a, { cwd, encoding: "utf8" });
    if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
  };
  const repo = join(base, "target");
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(
    repo,
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@x.invalid",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "i",
  );
  commission(repo);

  async function run(args: string[], more: Partial<AssimilationIo> = {}) {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runAssimilationCommand(args, {
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      here: "pc",
      sectors: async () => ["pc", "mac"],
      dispatch: async () => ({ ok: true, message: "started" }),
      reaTool: () => tool(true),
      ...more,
    });
    return { code, out, err };
  }

  let id = "";
  test("an Assimilation with one Species here and one on the Mac", async () => {
    const r = await run([
      "new",
      "--species",
      "C:/tools/tool.exe@pc",
      "--species",
      "/Applications/Notes.app@mac",
      "--understand",
      "what the tool does",
      "--project",
      "target",
      "--json",
    ]);
    expect(r.err.join("\n")).toContain("the Scan runs on mac");
    expect(r.code).toBe(0);
    id = JSON.parse(r.out[0] as string).id;
    expect(id).not.toBe("");
  });

  test("a Species on this machine: REA runs here, its page and Evidence go into the Scan", async () => {
    const f = fakeRea();
    const r = await run(["rea", id, "tool"], { reaSpawn: f.spawn });
    expect(r.err).toEqual([]);
    expect(r.code).toBe(0);
    expect(f.calls[0]?.slice(2)).toEqual([
      "inspect-artifact",
      "C:/tools/tool.exe",
      "--json",
    ]);
    const page = join(repo, reaReportPath(id, "tool"));
    const ev = join(repo, reaEvidencePath(id, "tool"));
    expect(readFileSync(page, "utf8")).toContain("# REA analysis of tool");
    expect(JSON.parse(readFileSync(ev, "utf8"))).toEqual(EVIDENCE);
    expect(r.out.join("\n")).toContain(`put into the Scan of tool`);
    const sp = locate(id).record.species.find((s) => s.name === "tool");
    expect(sp?.rea).toMatchObject({
      analysis: "inspect-artifact",
      via: "rea-tool",
      sector: "pc",
      ok: true,
      report: reaReportPath(id, "tool"),
      evidence: reaEvidencePath(id, "tool"),
    });
    const show = await run(["show", id, "--json"]);
    expect(JSON.parse(show.out[0] as string).rea.tool.report).toBe(
      reaReportPath(id, "tool"),
    );
    const text = await run(["show", id]);
    expect(text.out.join("\n")).toContain("REA inspect-artifact ran on pc");
  });

  test("a Species on another machine: REA runs there through its fleetctl; the result lands here", async () => {
    const calls: { sector: string; args: string[] }[] = [];
    const remoteResult = {
      ...runReaAnalysis({
        path: "/Applications/Notes.app",
        tool: null,
        sector: "mac",
        spawn: fakeRea().spawn,
      }),
    };
    const local = fakeRea();
    const r = await run(["rea", id, "notes", "--json"], {
      reaSpawn: local.spawn,
      remote: async (sector, args) => {
        calls.push({ sector, args });
        return { code: 0, stdout: JSON.stringify(remoteResult), stderr: "" };
      },
    });
    expect(r.err).toEqual([]);
    expect(r.code).toBe(0);
    expect(local.calls).toEqual([]);
    expect(calls).toEqual([
      {
        sector: "mac",
        args: ["assimilation", "rea-run", "/Applications/Notes.app", "--json"],
      },
    ]);
    expect(JSON.parse(r.out[0] as string)).toMatchObject({
      sector: "mac",
      via: "installed",
      ok: true,
    });
    expect(existsSync(join(repo, reaReportPath(id, "notes")))).toBe(true);
  });

  test("the other machine unreachable or without the command: refused, nothing recorded", async () => {
    const r = await run(
      ["rea", id, "notes", "--analysis", "inspect-artifact"],
      {
        remote: async () => ({
          code: 1,
          stdout: "",
          stderr: "fleet mac is not reachable: no route",
        }),
      },
    );
    expect(r.code).toBe(1);
    expect(r.err[0]).toContain(
      "REA did not run on mac: fleet mac is not reachable",
    );
  });

  test("REA failing is recorded on the Scan and exits 1", async () => {
    const r = await run(["rea", id, "tool", "--analysis", "analyze-native"], {
      reaSpawn: fakeRea("fail").spawn,
    });
    expect(r.code).toBe(1);
    expect(r.out[0]).toContain("failed, exit 2");
    const sp = locate(id).record.species.find((s) => s.name === "tool");
    expect(sp?.rea).toMatchObject({ analysis: "analyze-native", ok: false });
    expect(
      readFileSync(join(repo, reaReportPath(id, "tool")), "utf8"),
    ).toContain("Ghidra is not installed");
  });

  test("an unknown Species is refused", async () => {
    const r = await run(["rea", id, "nope"]);
    expect(r.code).toBe(1);
    expect(r.err[0]).toContain("has no Species nope");
  });

  test("rea-run prints the result as JSON for the calling machine", async () => {
    const r = await run(["rea-run", "/x/tool.exe", "--json"], {
      reaSpawn: fakeRea().spawn,
    });
    expect(r.code).toBe(0);
    const v = JSON.parse(r.out[0] as string);
    expect(isReaRunResult(v)).toBe(true);
    expect(v.sector).toBe("pc");
  });

  test("the Scan's brief points its worker at the REA page", () => {
    const plan = readPlan(repo);
    if (plan === undefined) throw new Error("no plan");
    const scan = plan.items.find(
      (i) => i.kind === "rea" && i.program === "C:/tools/tool.exe",
    );
    if (scan === undefined) throw new Error("no Scan");
    const brief = renderBrief({
      kind: "build",
      plan,
      item: scan,
      charter: parseCharter("schema_version = 1"),
    });
    expect(brief).toContain(
      `its page is docs/assimilations/${id}/rea-tool.md and its Evidence docs/assimilations/${id}/rea-tool.json`,
    );
  });
});
