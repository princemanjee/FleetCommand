// Proving a harness on a local model (plan task 122): `fleetctl route prove` runs Claude Code
// or Codex, headless, against a model at StarFleet Command (for oMLX `omlx/<model>`) on one
// small coding task that needs a file read, an edit and a command run, then runs the task's
// check and writes the result to `local-proof.jsonl` in the fleet home. Which harness and
// model finish the task is what the file records; nothing is assumed from a model's name.
// The task's folder is a scratch folder in the system temp folder. Arguments are lists, and
// a Windows .cmd shim is started through `programInvocation`. Standard library only.
import { spawn } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { findShipClass } from "./adapters.ts";
import { type FleetHomeOptions, getFleetHome } from "./fleet-home.ts";
import { codexRouteArgs, LOCAL_KEY_ENV } from "./local-route.ts";
import {
  joinPath,
  type Platform,
  programInvocation,
  resolveProgram,
} from "./paths.ts";
import { readSecret, type SecretOptions } from "./secret-store.ts";

export const PROOF_FILE = "local-proof.jsonl";
export const PROOF_CLASSES = ["claude-code", "codex"] as const;

const SLUG_SOURCE = `// Turns a title into a URL slug.
export function slugify(title) {
  return title.toLowerCase().replace(" ", "-");
}
`;

/** The one-line task the harness is given. */
export const PROOF_PROMPT =
  "In this folder slugify() in slug.mjs is wrong: it must lower-case the text, replace every run of characters that are not letters or digits with a single hyphen, and strip hyphens from both ends. Read slug.mjs, fix it by editing the file, then run: node check.mjs. Stop when the check prints PASS.";

const CHECK_SOURCE = `import { slugify } from "./slug.mjs";
const cases = [["Hello World", "hello-world"], ["  A  b--C!! ", "a-b-c"], ["Plan 122: local models", "plan-122-local-models"]];
for (const [a, want] of cases) {
  const got = slugify(a);
  if (got !== want) { console.log("FAIL " + JSON.stringify(a) + " gave " + JSON.stringify(got)); process.exit(1); }
}
console.log("PASS");
`;

/** The same check, in this process, so it needs no JavaScript runtime on the path. */
export async function runProofCheck(
  dir: string,
): Promise<{ passed: boolean; detail: string }> {
  const file = joinPath(
    { platform: process.platform as Platform },
    dir,
    "slug.mjs",
  );
  try {
    const mod = (await import(
      `${pathToFileURL(file).href}?t=${Date.now()}${Math.random()}`
    )) as { slugify?: (s: string) => string };
    const cases: [string, string][] = [
      ["Hello World", "hello-world"],
      ["  A  b--C!! ", "a-b-c"],
      ["Plan 122: local models", "plan-122-local-models"],
    ];
    for (const [a, want] of cases) {
      const got = mod.slugify?.(a);
      if (got !== want)
        return {
          passed: false,
          detail: `slugify(${JSON.stringify(a)}) gave ${JSON.stringify(got)}`,
        };
    }
    return { passed: true, detail: "check passed" };
  } catch (e) {
    return {
      passed: false,
      detail: `the check could not run: ${(e as Error).message}`,
    };
  }
}

export interface ProofOptions extends FleetHomeOptions {
  shipClass: string;
  /** The model as StarFleet Command names it, `omlx/<model>`. */
  model: string;
  /** The StarFleet Command address. */
  url: string;
  /** The name of the key in the secret store, when the service wants one. */
  keyName?: string;
  secrets?: SecretOptions;
  /** A program path in place of the harness's own. */
  program?: string;
  timeoutMs?: number;
  /** Keep the scratch folder and name it in the result. */
  keep?: boolean;
  /** The whole argument list in place of the class's own (tests run a stand-in program). */
  argv?: string[];
  platform?: Platform;
}

export interface ProofResult {
  at: string;
  class: string;
  model: string;
  passed: boolean;
  exit_code: number | null;
  ms: number;
  detail: string;
  dir?: string;
}

/** The argument list that runs the class headless on the task. */
export function proofArgv(
  cls: string,
  model: string,
  url: string,
  platform: Platform,
): string[] {
  if (cls === "claude-code")
    return [
      "-p",
      PROOF_PROMPT,
      "--model",
      model,
      "--permission-mode",
      "acceptEdits",
      "--allowedTools",
      "Read,Edit,Write,Bash",
    ];
  return [
    "exec",
    "--skip-git-repo-check",
    "--sandbox",
    "workspace-write",
    "--model",
    model,
    ...codexRouteArgs(`${url.replace(/\/$/, "")}/v1`, platform),
    PROOF_PROMPT,
  ];
}

function proofFile(o: FleetHomeOptions): string {
  return joinPath(
    { platform: process.platform as Platform },
    getFleetHome(o),
    PROOF_FILE,
  );
}

export function readProofs(o: FleetHomeOptions = {}): ProofResult[] {
  const f = proofFile(o);
  if (!existsSync(f)) return [];
  const out: ProofResult[] = [];
  for (const l of readFileSync(f, "utf8").split("\n")) {
    try {
      out.push(JSON.parse(l) as ProofResult);
    } catch {}
  }
  return out;
}

/** Run one harness on the sample task, check it and record the result. Never throws for a harness that fails. */
export async function proveHarness(o: ProofOptions): Promise<ProofResult> {
  const platform = o.platform ?? (process.platform as Platform);
  const cls = findShipClass(o.shipClass);
  const started = Date.now();
  const dir = mkdtempSync(joinPath({ platform }, tmpdir(), "fleet-proof-"));
  writeFileSync(joinPath({ platform }, dir, "slug.mjs"), SLUG_SOURCE);
  writeFileSync(joinPath({ platform }, dir, "check.mjs"), CHECK_SOURCE);
  const result = (
    passed: boolean,
    exit: number | null,
    detail: string,
  ): ProofResult => ({
    at: new Date().toISOString(),
    class: cls.name,
    model: o.model,
    passed,
    exit_code: exit,
    ms: Date.now() - started,
    detail,
    ...(o.keep ? { dir } : {}),
  });
  let r: ProofResult;
  try {
    let key: string | undefined;
    if (o.keyName !== undefined)
      key = await readSecret(o.keyName, { ...o, ...o.secrets });
    const program =
      o.program ??
      resolveProgram(cls.program, {
        platform,
        pathEnv: process.env.PATH ?? process.env.Path ?? "",
        pathExt: process.env.PATHEXT,
      }) ??
      cls.program;
    const inv = programInvocation(
      program,
      o.argv ?? proofArgv(cls.name, o.model, o.url, platform),
      platform,
    );
    const env: Record<string, string | undefined> = { ...process.env };
    if (cls.name === "claude-code") {
      env.ANTHROPIC_BASE_URL = o.url.replace(/\/$/, "");
      if (key !== undefined) env.ANTHROPIC_AUTH_TOKEN = key;
    } else if (key !== undefined) env[LOCAL_KEY_ENV] = key;
    const exit = await new Promise<number | null | "timeout" | Error>(
      (done) => {
        const child = spawn(inv.command, inv.args, {
          cwd: dir,
          env,
          stdio: ["ignore", "ignore", "ignore"],
          windowsHide: true,
          windowsVerbatimArguments: inv.windowsVerbatimArguments,
        });
        const timer = setTimeout(() => {
          child.kill();
          done("timeout");
        }, o.timeoutMs ?? 600_000);
        child.once("error", (e) => {
          clearTimeout(timer);
          done(e);
        });
        child.once("exit", (code) => {
          clearTimeout(timer);
          done(code);
        });
      },
    );
    if (exit instanceof Error)
      r = result(false, null, `the harness did not start: ${exit.message}`);
    else if (exit === "timeout")
      r = result(false, null, "the harness did not finish in time");
    else {
      const c = await runProofCheck(dir);
      r = result(
        c.passed,
        exit,
        c.passed
          ? c.detail
          : `${c.detail}${exit === 0 ? "" : `; the harness exited ${exit}`}`,
      );
    }
  } catch (e) {
    r = result(false, null, e instanceof Error ? e.message : String(e));
  } finally {
    if (!o.keep) rmSync(dir, { recursive: true, force: true });
  }
  mkdirSync(getFleetHome(o), { recursive: true });
  appendFileSync(proofFile(o), `${JSON.stringify(r)}\n`);
  return r;
}
