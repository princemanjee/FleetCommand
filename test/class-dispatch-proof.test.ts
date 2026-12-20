// Plan task P8.SS1.SH1.T50, proof run: dispatch a scratch Task to a real Commander of a
// class other than Claude Code (antigravity, gemini, opencode, ...) in a private herdr-core and
// wait for the Commander itself to run `fleetctl report done` from its berth: the brief
// arrived, the agent worked in the berth and reached the ledger. A real launch costs model
// tokens, so this runs only for the classes named in FLEET_PROOF_CLASS (a comma list), and
// only where the class's program is installed. FLEET_PROOF_MODEL overrides the cheap model.
// FLEET_PROOF_LOCAL_MODEL puts the Commander on a local route (oMLX) instead, with
// FLEET_PROOF_LOCAL_SERVER (default http://127.0.0.1:8000/v1), FLEET_PROOF_LOCAL_ON (a Sector,
// reached through the tunnel; its name is read from this machine's core) and FLEET_PROOF_LOCAL_KEY.
// FLEET_PROOF_DESC replaces the Task's text and FLEET_PROOF_EXPECT is then text the done line
// must hold (Perplexity: a question, and a word of its answer).
// FLEET_PROOF_TEMPLATE names an agent template (task P23.SS1.SH1.T3): its effort, tool allow
// list and MCP servers go on the launch, and the Task asks the agent which tools and MCP servers
// it has. Such an agent may have no shell to report with, so its answer is read from its screen
// once it has worked and gone idle (or ended), printed, and checked against FLEET_PROOF_EXPECT.
// The same command on macOS and Windows:
//   FLEET_PROOF_CLASS=antigravity bun test --timeout 600000 test/class-dispatch-proof.test.ts
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  closeAgent,
  findShipClass,
  listAgents,
  SHIP_CLASSES,
} from "../src/adapters.ts";
import {
  type AgentTemplate,
  loadTemplates,
  toAgentTemplate,
} from "../src/agent-templates.ts";
import { commission } from "../src/commission.ts";
import { dispatchTask } from "../src/dispatch.ts";
import { createHcClient } from "../src/herdr/client.ts";
import { connectHc, type HcSession } from "../src/herdr/transport.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import type { LocalRoute } from "../src/local-route.ts";
import { fsIsFile, type Platform, resolveProgram } from "../src/paths.ts";
import { importPlan, type Plan } from "../src/plan-store.ts";
import { REPORT_KIND } from "../src/report.ts";
import { teardownTask } from "../src/teardown.ts";
import { findHc, type PrivateCore, startPrivateCore } from "./private-core.ts";

const platform = process.platform as Platform;
const wanted = (process.env.FLEET_PROOF_CLASS ?? "")
  .split(",")
  .map((s) => s.trim())
  .filter((s) => s !== "");
const hc = findHc();
const TASK = "E1.F1.S1.T1";

function installed(program: string): boolean {
  return (
    resolveProgram(program, {
      platform,
      pathEnv: process.env.PATH ?? "",
      isFile: fsIsFile(platform),
    }) !== undefined
  );
}

const PLAN: Plan = {
  title: "Proof",
  project: "proof",
  labels: {
    epic: "Planet",
    feature: "Space Station",
    sprint: "Ship",
    task: "Task",
    item: "Target",
  },
  items: [
    {
      id: "E1",
      level: "epic",
      parent: null,
      title: "Proof",
      status: "backlog",
      desc: "",
    },
    {
      id: "E1.F1",
      level: "feature",
      parent: "E1",
      title: "Proof",
      status: "backlog",
      desc: "",
    },
    {
      id: "E1.F1.S1",
      level: "sprint",
      parent: "E1.F1",
      title: "Proof",
      status: "backlog",
      desc: "",
    },
    {
      id: TASK,
      level: "task",
      parent: "E1.F1.S1",
      title: "Report ready",
      status: "backlog",
      ref: 1,
      after: [],
      priority: "normal",
      desc:
        process.env.FLEET_PROOF_DESC ??
        (process.env.FLEET_PROOF_TEMPLATE === undefined
          ? 'This is a proof run. From your current folder run exactly this one shell command: fleetctl report done "proof ready". Change no file and run nothing else.'
          : "This is a proof run. Do not call any tool and change nothing. Answer in text only: print the line TOOLS: followed by the exact names of every tool declared to you in this session, comma separated, then the line MCP: followed by the names of every MCP server you are connected to, or the word none. Then stop."),
    },
  ],
};

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

const classes = SHIP_CLASSES.filter((c) => wanted.includes(c.name));

/** The template's limits, when FLEET_PROOF_TEMPLATE names one. */
function proofTemplate(): AgentTemplate | undefined {
  const slug = process.env.FLEET_PROOF_TEMPLATE;
  if (slug === undefined) return undefined;
  const found = loadTemplates().find((t) => t.slug === slug);
  if (found === undefined) throw new Error(`no agent template ${slug}`);
  return toAgentTemplate(found);
}
const template = proofTemplate();

describe.skipIf(classes.length === 0 || hc === undefined)(
  "dispatch to a real Commander that reports (opt-in: FLEET_PROOF_CLASS)",
  () => {
    let core: PrivateCore;
    let session: HcSession | undefined;
    // This machine's own core, read for its Sectors only when a local route names one.
    let sectors: HcSession | undefined;
    const homeBefore = process.env.FLEET_HOME;
    beforeAll(() => {
      core = startPrivateCore(hc as string);
    });
    afterAll(() => {
      session?.close();
      sectors?.close();
      core?.stop();
      if (homeBefore === undefined) delete process.env.FLEET_HOME;
      else process.env.FLEET_HOME = homeBefore;
    });

    for (const c of classes) {
      test.skipIf(!installed(c.program))(
        `${c.name}: the Commander takes the brief and reports done`,
        async () => {
          const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-cp-")));
          // The Commander's own fleetctl reports into this fleet home (dispatch passes it on).
          process.env.FLEET_HOME = base;
          const repo = join(base, "dock");
          mkdirSync(repo);
          git(repo, "init", "-q");
          git(repo, "config", "user.email", "t@example.invalid");
          git(repo, "config", "user.name", "t");
          writeFileSync(join(repo, "a.txt"), "a\n");
          writeFileSync(join(repo, ".gitignore"), ".fleet/\n");
          git(repo, "add", "a.txt", ".gitignore");
          git(repo, "commit", "-q", "-m", "init");
          commission(repo);
          await importPlan(repo, JSON.stringify(PLAN), { home: base });

          session ??= await core.connect(60_000);
          const client = createHcClient(session);
          const cls = findShipClass(c.name);
          const on = process.env.FLEET_PROOF_LOCAL_ON;
          const localRoute: LocalRoute | undefined =
            process.env.FLEET_PROOF_LOCAL_MODEL === undefined
              ? undefined
              : {
                  server:
                    process.env.FLEET_PROOF_LOCAL_SERVER ??
                    "http://127.0.0.1:8000/v1",
                  model: process.env.FLEET_PROOF_LOCAL_MODEL,
                  ...(on === undefined ? {} : { on }),
                  ...(process.env.FLEET_PROOF_LOCAL_KEY === undefined
                    ? {}
                    : { keyName: process.env.FLEET_PROOF_LOCAL_KEY }),
                };
          if (on !== undefined) sectors ??= await connectHc();
          const t0 = Date.now();
          const r = await dispatchTask(
            client,
            {
              task: TASK,
              repo,
              kind: "build",
              shipClass: cls,
              readyTimeoutMs: 120_000,
              ...(localRoute === undefined
                ? {
                    model:
                      process.env.FLEET_PROOF_MODEL ??
                      (template?.class === cls.name
                        ? template.model
                        : cls.cheapModel),
                  }
                : { localRoute }),
              ...(template === undefined
                ? {}
                : {
                    limits: {
                      template: template.slug,
                      effort: template.effort,
                      tools: template.tools.allow,
                      mcp: template.tools.mcp,
                      readOnly: template.tools.read_only,
                    },
                  }),
            },
            {
              home: base,
              ledger: { home: base, mirrorDir: null },
              // The Sectors are those of this machine's own core; the tunnel runs in the private one.
              ...(sectors === undefined
                ? {}
                : { local: { tunnel: { sectors: createHcClient(sectors) } } }),
            },
          );
          const launchedS = ((Date.now() - t0) / 1000).toFixed(1);
          const seen: string[] = [];
          let line: string | undefined;
          const readScreen = async (): Promise<string> => {
            const screen = await client
              .call("terminal.read", { terminal: r.address })
              .catch(() => ({ text: "" }));
            return (screen as { text: string }).text;
          };
          if (r.limits !== undefined) {
            const got = (await client
              .call("terminal.get", { terminal: r.address })
              .catch(() => ({}))) as { argv?: string[] };
            console.log(`launch argv: ${JSON.stringify(got.argv ?? null)}`);
            for (const a of r.limits.applied) console.log(`applied: ${a}`);
            for (const n of r.limits.notSupported)
              console.log(`not supported: ${n}`);
          }
          try {
            const file = ledgerPath(repo, { home: base });
            const deadline = Date.now() + 300_000;
            for (;;) {
              const row = (await listAgents(client)).find(
                (x) => x.address === r.address,
              );
              const state = row?.state ?? "gone";
              if (seen.at(-1) !== state) seen.push(state);
              // A template run answers on its screen: read it once the agent worked and stopped.
              // Codex may report idle before it reports working, so the answer itself is looked
              // for: a line that starts with MCP: (the brief's own "MCP:" is mid-line).
              const answered =
                template !== undefined &&
                state !== "working" &&
                /^\s*[•●]?\s*MCP:/m.test(await readScreen());
              if (template !== undefined && (answered || state === "exited")) {
                await new Promise((x) => setTimeout(x, 2000));
                const text = await readScreen();
                line = text;
                console.log(
                  `screen of ${c.name}:\n${text
                    .split("\n")
                    .filter((l) => l.trim() !== "")
                    .slice(-40)
                    .join("\n")}`,
                );
                break;
              }
              const done = readLedger(file).records.find(
                (x) => x.kind === REPORT_KIND && x.data?.state === "done",
              );
              if (done !== undefined) {
                line = String(done.data?.line);
                break;
              }
              if (state === "exited" || state === "gone") break;
              if (
                Date.now() > deadline ||
                (state === "blocked" && Date.now() - t0 > 90_000)
              ) {
                const screen = await client
                  .call("terminal.read", { terminal: r.address })
                  .catch(() => ({ text: "" }));
                const text = (screen as { text: string }).text;
                const tail = text
                  .split("\n")
                  .filter((l) => l.trim() !== "")
                  .slice(-30)
                  .join("\n");
                console.log(`screen of ${c.name} at the end:\n${tail}`);
                break;
              }
              await new Promise((x) => setTimeout(x, 1000));
            }
            console.log(
              `proof class dispatch ${c.name} ${platform}: launched in ${launchedS}s; ${seen.join(" -> ")}; ${template === undefined ? `report done ${JSON.stringify(line ?? null)}` : "answer on the screen above"} after ${((Date.now() - t0) / 1000).toFixed(1)}s`,
            );
          } finally {
            await teardownTask(
              client,
              { task: TASK, repo },
              { home: base, ledger: { home: base, mirrorDir: null } },
            ).catch(() => closeAgent(client, r.address).catch(() => undefined));
            try {
              rmSync(base, { recursive: true, force: true, maxRetries: 5 });
            } catch {
              // a program that was just closed may still hold the folder
            }
          }
          if (template !== undefined)
            expect(line?.toUpperCase() ?? "").toContain("MCP:");
          else if (process.env.FLEET_PROOF_EXPECT === undefined)
            expect(line).toBe("proof ready");
          else
            expect(line?.toLowerCase()).toContain(
              process.env.FLEET_PROOF_EXPECT.toLowerCase(),
            );
        },
        600_000,
      );
    }
  },
);
