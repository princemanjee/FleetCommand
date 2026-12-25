// Whether the installed Codex lists the Codex class's default model (task P10.SS1.SH1.T147).
// Run by hand after a Codex upgrade: bun dev/codex-models-live.ts
// It was a test until task P30.SS1.SH1.T49: on 25 Dec 2026 the Mac's `codex` hung at every start, and
// that failed the whole check. It asks for the catalog inside the program (`codex debug models
// --bundled`: no network, no sign-in) with a throwaway CODEX_HOME, so the owner's own is not touched.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findShipClass, unwrapNpmShim } from "../src/adapters.ts";
import { codexListedModels } from "../src/codex-models.ts";

const LIMIT_MS = 30_000;

/** What is wrong, or undefined when the default model is listed. */
function problem(program: string, model: string): string | undefined {
  const home = mkdtempSync(join(tmpdir(), "codex-models-"));
  try {
    // On Windows `codex` is an npm batch shim, which spawnSync cannot start: run what it runs.
    const [cmd, ...pre] = unwrapNpmShim(program) ?? [program];
    const r = spawnSync(
      cmd as string,
      [...pre, "debug", "models", "--bundled"],
      {
        env: { ...process.env, CODEX_HOME: home },
        encoding: "utf8",
        windowsHide: true,
        timeout: LIMIT_MS,
        // A program macOS holds at its start does not always end on a plain stop.
        killSignal: "SIGKILL",
      },
    );
    if (r.status !== 0)
      return `${program} gave no model list (${r.error?.message ?? `exit ${r.status}`}): ${(r.stderr ?? "").trim()}`;
    const listed = codexListedModels(r.stdout);
    return listed.includes(model)
      ? undefined
      : `${model} is not in the list of ${program}: ${listed.join(", ")}`;
  } catch (e) {
    return (e as Error).message;
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  }
}

const program = Bun.which("codex");
const model = findShipClass("codex").cheapModel;
const wrong =
  program === null
    ? "no codex program is installed here"
    : problem(program, model);
console.log(wrong ?? `ok: ${program} lists ${model}`);
process.exit(wrong === undefined ? 0 : 1);
