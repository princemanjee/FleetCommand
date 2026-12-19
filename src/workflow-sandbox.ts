// Workflow script runner in a deterministic sandbox (task P21.SS4.SH1.T1).
//
// A workflow script starts with `export const meta = { name, description, phases }`
// and calls agent(), parallel(), pipeline(), phase(), log() and budget(). It runs
// inside a WebAssembly build of QuickJS (quickjs-emscripten-core with the
// single-file release-sync build, so a compiled fleetctl carries it with no
// .wasm file beside it). The script has no clock (no Date), no random
// (no Math.random), no way to make code from text (no eval, no Function
// constructor of any kind), no WeakRef or FinalizationRegistry, a step deadline
// (each slice of script work must finish within stepMs) and size caps (source,
// memory, stack, and every value that crosses into or out of the sandbox).
//
// Each agent() call gets a key that chains the previous call's key, the prompt,
// the Ship Class, the model and the schema. A rerun given the earlier run's
// call records replays every call whose key matches, in order, up to the first
// one that does not (or that did not finish); from there on calls run again.
//
// The agent itself is a function the caller passes in. This module never
// dispatches anything: the plan-backed runs (P21.SS4.SH1.T2) give it one that
// does, and the tests give it a fake.

import { createHash } from "node:crypto";
import variant from "@jitl/quickjs-singlefile-mjs-release-sync";
import {
  DefaultIntrinsics,
  newQuickJSWASMModuleFromVariant,
  type QuickJSContext,
  type QuickJSDeferredPromise,
  type QuickJSHandle,
  type QuickJSRuntime,
  type QuickJSWASMModule,
} from "quickjs-emscripten-core";
import { checkSchema, type JsonSchema } from "./workflow-schema";

export type WorkflowPhase = { title: string; detail?: string };
export type WorkflowMeta = {
  name: string;
  description: string;
  phases?: WorkflowPhase[];
};

/** One agent() call as the agent function sees it. */
export type AgentCall = {
  index: number;
  key: string;
  prompt: string;
  label?: string;
  class?: string;
  model?: string;
  schema?: JsonSchema;
  phase?: string;
  /** Set on a repair attempt: the result before did not fit the schema. */
  repair?: { attempt: number; problems: string[] };
};

export type AgentAnswer = { result: unknown; costUsd?: number };
export type AgentFn = (call: AgentCall) => Promise<AgentAnswer>;

export type CallRecord = {
  index: number;
  key: string;
  label?: string;
  phase?: string;
  status: "done" | "failed";
  result?: unknown;
  error?: string;
  /** True when this run took the result from the earlier run instead of calling the agent. */
  replayed: boolean;
  costUsd?: number;
};

/** `held`: the run stopped at a call because its budget was spent (only with `holdOnBudget`). */
export type RunStatus = "done" | "failed" | "stopped" | "held";

export type RunResult = {
  status: RunStatus;
  meta?: WorkflowMeta;
  result?: unknown;
  error?: string;
  /** Finished calls of this run, by index. */
  calls: CallRecord[];
  logs: string[];
  /** Calls the agent function was asked to answer in this run. */
  ran: number;
  /** Calls answered from the earlier run's records. */
  replayed: number;
};

export type RunOptions = {
  agent: AgentFn;
  args?: unknown;
  /** The earlier run's call records, to replay. */
  previous?: CallRecord[];
  signal?: AbortSignal;
  /** Most agent() calls one run may make (default 200). */
  maxCalls?: number;
  /** Dollars this run may spend on calls it runs (no limit when unset). */
  budgetUsd?: number;
  /** Dollars spent before this run started (an earlier part of the same run); counts against `budgetUsd`. */
  spentBeforeUsd?: number;
  /**
   * With `budgetUsd`: a call asked for once the budget is spent stops the run as `held` instead of
   * failing that call (task P21.SS4.SH1.T2); the call is not made, so a resume makes it.
   */
  holdOnBudget?: boolean;
  /** Repair attempts when a result does not fit its schema (default 2). */
  repairAttempts?: number;
  /** Longest one slice of script work may run, in ms (default 1000). */
  stepMs?: number;
  maxSourceBytes?: number;
  memoryBytes?: number;
  stackBytes?: number;
  /** Largest JSON value that may cross into or out of the sandbox (default 1 MiB). */
  maxValueBytes?: number;
  onCall?: (record: CallRecord) => void;
  onLog?: (line: string) => void;
};

export const WORKFLOW_DEFAULTS = {
  maxCalls: 200,
  repairAttempts: 2,
  stepMs: 1000,
  maxSourceBytes: 256 * 1024,
  memoryBytes: 64 * 1024 * 1024,
  stackBytes: 1024 * 1024,
  maxValueBytes: 1024 * 1024,
} as const;

const KEY_SEED = "fleet-workflow-v1";
const META_RE =
  /^(\s*(?:\/\/[^\n]*\n|\/\*[\s\S]*?\*\/\s*)*)export\s+const\s+meta\s*=/;
const META_READ = "__fleet_meta_read__";

/** The key of a call: it chains the key before it. */
export function callKey(
  previousKey: string,
  prompt: string,
  cls: string | undefined,
  model: string | undefined,
  schema: JsonSchema | undefined,
): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        previousKey,
        prompt,
        cls ?? null,
        model ?? null,
        schema ?? null,
      ]),
    )
    .digest("hex");
}

export const FIRST_KEY = KEY_SEED;

let modulePromise: Promise<QuickJSWASMModule> | undefined;
function quickjs(): Promise<QuickJSWASMModule> {
  modulePromise ??= newQuickJSWASMModuleFromVariant(variant);
  return modulePromise;
}

// Runs in the sandbox before the script. It takes away what would make a run
// depend on anything but its inputs, then puts the workflow API in place.
const PRELUDE = `(function () {
  "use strict";
  var g = globalThis;
  var noCode = function () { throw new TypeError("making code from text is not allowed in a workflow"); };
  [function () {}, async function () {}, function* () {}, async function* () {}].forEach(function (f) {
    Object.defineProperty(Object.getPrototypeOf(f), "constructor", { value: noCode, writable: false, configurable: false });
  });
  ["eval", "Function", "Date", "WeakRef", "FinalizationRegistry"].forEach(function (n) { delete g[n]; });
  delete Math.random;
  var host = {};
  ["__agent", "__phase", "__log", "__budget", "__meta", "__done", "__fail"].forEach(function (n) { host[n] = g[n]; delete g[n]; });
  var describe = function (e) {
    if (e && typeof e === "object" && "message" in e) return (e.name || "Error") + ": " + e.message + (e.stack ? "\\n" + e.stack : "");
    return String(e);
  };
  var show = function (v) { return typeof v === "string" ? v : JSON.stringify(v); };
  var hide = function (name, value) { Object.defineProperty(g, name, { value: value, writable: false, enumerable: false, configurable: true }); };
  hide("agent", function agent(prompt, opts) {
    if (typeof prompt !== "string") throw new TypeError("agent(prompt, opts) needs a string prompt");
    return host.__agent(prompt, JSON.stringify(opts === undefined ? {} : opts)).then(function (s) { return JSON.parse(s); });
  });
  hide("parallel", function parallel(fns) {
    if (!Array.isArray(fns)) throw new TypeError("parallel(fns) needs a list of functions");
    fns.forEach(function (fn) { if (typeof fn !== "function") throw new TypeError("parallel(fns) takes functions, not promises"); });
    return Promise.all(fns.map(async function (fn, i) {
      try { return await fn(); } catch (e) { host.__log("parallel: branch " + i + " failed: " + describe(e).split("\\n")[0]); return null; }
    }));
  });
  hide("pipeline", function pipeline(items) {
    var stages = Array.prototype.slice.call(arguments, 1);
    if (!Array.isArray(items)) throw new TypeError("pipeline(items, ...stages) needs a list of items");
    stages.forEach(function (s) { if (typeof s !== "function") throw new TypeError("pipeline stages must be functions"); });
    return Promise.all(items.map(async function (item, index) {
      var value = item;
      try {
        for (var s = 0; s < stages.length; s++) value = await stages[s](value, item, index);
        return value;
      } catch (e) { host.__log("pipeline: item " + index + " failed: " + describe(e).split("\\n")[0]); return null; }
    }));
  });
  hide("phase", function phase(title) {
    var problem = host.__phase(String(title));
    if (problem) throw new TypeError(problem);
  });
  hide("log", function log(text) { host.__log(show(text)); });
  hide("budget", function budget() { return JSON.parse(host.__budget()); });
  var metaSet = false;
  Object.defineProperty(g, "__workflowMeta", { enumerable: false, configurable: false, value: Object.freeze({
    set v(value) {
      if (metaSet) throw new TypeError("meta is set once");
      metaSet = true;
      var problem = host.__meta(JSON.stringify(value));
      if (problem === "${META_READ}") throw new Error("${META_READ}");
      if (problem) throw new TypeError(problem);
    }
  }) });
  hide("__begin", function (argsJson) {
    delete g.__begin;
    var run = g.__workflow;
    delete g.__workflow;
    run(JSON.parse(argsJson)).then(
      function (r) { host.__done(JSON.stringify(r === undefined ? null : r)); },
      function (e) { host.__fail(describe(e)); });
  });
})();`;

class StopError extends Error {}

const round6 = (n: number): number => Math.round(n * 1e6) / 1e6;

function byteLength(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

function checkMeta(value: unknown): string {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return "meta must be an object";
  const m = value as Record<string, unknown>;
  if (typeof m.name !== "string" || !m.name.trim())
    return "meta.name must be a non-empty string";
  if (typeof m.description !== "string")
    return "meta.description must be a string";
  if (m.phases !== undefined) {
    if (!Array.isArray(m.phases)) return "meta.phases must be a list";
    for (const p of m.phases) {
      if (
        !p ||
        typeof p !== "object" ||
        typeof (p as WorkflowPhase).title !== "string"
      ) {
        return "each of meta.phases needs a title";
      }
    }
  }
  return "";
}

/** Turns the script into a function the sandbox can call, keeping its line numbers. */
export function wrapScript(source: string): string {
  if (!META_RE.test(source)) {
    throw new Error(
      "a workflow script must start with: export const meta = { name, description, phases }",
    );
  }
  const body = source.replace(META_RE, "$1const meta = __workflowMeta.v =");
  return `globalThis.__workflow = async function (args) {${body}\n};`;
}

type Internal = RunOptions & { metaOnly?: boolean };

/** Reads a script's meta without running anything past it. */
export async function readWorkflowMeta(source: string): Promise<WorkflowMeta> {
  const r = await execute(source, {
    agent: () => Promise.reject(new Error("no agent while reading meta")),
    metaOnly: true,
  });
  if (!r.meta) throw new Error(r.error ?? "the script set no meta");
  return r.meta;
}

/** Runs a workflow script. */
export function runWorkflow(
  source: string,
  options: RunOptions,
): Promise<RunResult> {
  return execute(source, options);
}

async function execute(source: string, o: Internal): Promise<RunResult> {
  const limits = {
    maxCalls: o.maxCalls ?? WORKFLOW_DEFAULTS.maxCalls,
    repairAttempts: o.repairAttempts ?? WORKFLOW_DEFAULTS.repairAttempts,
    stepMs: o.stepMs ?? WORKFLOW_DEFAULTS.stepMs,
    maxSourceBytes: o.maxSourceBytes ?? WORKFLOW_DEFAULTS.maxSourceBytes,
    memoryBytes: o.memoryBytes ?? WORKFLOW_DEFAULTS.memoryBytes,
    stackBytes: o.stackBytes ?? WORKFLOW_DEFAULTS.stackBytes,
    maxValueBytes: o.maxValueBytes ?? WORKFLOW_DEFAULTS.maxValueBytes,
  };
  const calls: CallRecord[] = [];
  const logs: string[] = [];
  let meta: WorkflowMeta | undefined;
  let ran = 0;
  let replayed = 0;
  const snapshot = (
    status: RunStatus,
    extra: { result?: unknown; error?: string },
  ): RunResult => ({
    status,
    meta,
    ...extra,
    calls: [...calls].sort((a, b) => a.index - b.index),
    logs: [...logs],
    ran,
    replayed,
  });

  if (byteLength(source) > limits.maxSourceBytes) {
    return snapshot("failed", {
      error: `the script is over ${limits.maxSourceBytes} bytes`,
    });
  }
  let wrapped: string;
  try {
    wrapped = wrapScript(source);
  } catch (e) {
    return snapshot("failed", { error: (e as Error).message });
  }
  const argsJson = JSON.stringify(o.args === undefined ? null : o.args);
  if (byteLength(argsJson) > limits.maxValueBytes) {
    return snapshot("failed", {
      error: `args are over ${limits.maxValueBytes} bytes`,
    });
  }
  if (o.signal?.aborted) return snapshot("stopped", {});

  const mod = await quickjs();
  const rt: QuickJSRuntime = mod.newRuntime();
  rt.setMemoryLimit(limits.memoryBytes);
  rt.setMaxStackSize(limits.stackBytes);
  let deadline = Number.POSITIVE_INFINITY;
  rt.setInterruptHandler(() => Date.now() > deadline);
  const ctx: QuickJSContext = rt.newContext({
    intrinsics: { ...DefaultIntrinsics, Date: false },
  });

  const outstanding = new Set<QuickJSDeferredPromise>();
  let finished = false;
  let closed = false;
  let resolveRun: (r: RunResult) => void = () => {};
  const done = new Promise<RunResult>((res) => {
    resolveRun = res;
  });

  const cleanup = () => {
    if (closed) return;
    closed = true;
    o.signal?.removeEventListener("abort", onAbort);
    for (const d of outstanding) d.dispose();
    outstanding.clear();
    ctx.dispose();
    rt.dispose();
  };
  const finish = (
    status: RunStatus,
    extra: { result?: unknown; error?: string },
  ) => {
    if (finished) return;
    finished = true;
    resolveRun(snapshot(status, extra));
    // Never dispose the sandbox from inside its own call stack.
    setTimeout(cleanup, 0);
  };
  const onAbort = () => finish("stopped", {});
  o.signal?.addEventListener("abort", onAbort);

  const step = <T>(fn: () => T): T => {
    deadline = Date.now() + limits.stepMs;
    try {
      return fn();
    } finally {
      deadline = Number.POSITIVE_INFINITY;
    }
  };
  const describeHandle = (h: QuickJSHandle): string => {
    const v = ctx.dump(h);
    if (v && typeof v === "object" && "message" in v) {
      const e = v as { name?: string; message: string; stack?: string };
      return `${e.name ?? "Error"}: ${e.message}${e.stack ? `\n${e.stack}` : ""}`;
    }
    return String(v);
  };
  const drain = () => {
    if (finished) return;
    const res = step(() => rt.executePendingJobs());
    if (res.error) {
      const message = describeHandle(res.error);
      res.dispose();
      finish("failed", { error: message });
      return;
    }
    res.dispose();
    if (!finished && outstanding.size === 0) {
      finish("failed", {
        error: "the script is waiting on something that will never come",
      });
    }
  };
  const evalStep = (code: string, filename: string): boolean => {
    const r = step(() => ctx.evalCode(code, filename));
    if (r.error) {
      const message = describeHandle(r.error);
      r.dispose();
      if (o.metaOnly && meta && message.includes(META_READ)) finish("done", {});
      else finish("failed", { error: message });
      return false;
    }
    r.dispose();
    return true;
  };

  // State for calls.
  let currentPhase: string | undefined;
  let previousKey = FIRST_KEY;
  let nextIndex = 0;
  let running = 0;
  let spent = Math.max(0, Number(o.spentBeforeUsd ?? 0) || 0);
  let replaying = true;
  const earlier = new Map((o.previous ?? []).map((r) => [r.index, r]));

  const record = (r: CallRecord) => {
    calls.push(r);
    o.onCall?.(r);
  };

  // Answers reach the script in the order it asked, one at a time, with the
  // script's reaction run before the next. So the order of later calls, and
  // with it every key, depends only on the answers, never on which agent
  // finished first; a rerun asks the same calls in the same order.
  type Outcome = { ok: string } | { err: string };
  let nextSlot = 0;
  let deliverSlot = 0;
  const waiting = new Map<
    number,
    { d: QuickJSDeferredPromise; outcome: Outcome }
  >();
  const deliver = (d: QuickJSDeferredPromise, outcome: Outcome) => {
    if (closed || finished) {
      outstanding.delete(d);
      if (!closed) d.dispose();
      return;
    }
    if ("ok" in outcome) ctx.newString(outcome.ok).consume((h) => d.resolve(h));
    else ctx.newError(outcome.err).consume((h) => d.reject(h));
    outstanding.delete(d);
    d.dispose();
    drain();
  };
  const settle = (
    slot: number,
    d: QuickJSDeferredPromise,
    outcome: Outcome,
  ) => {
    waiting.set(slot, { d, outcome });
    for (
      let next = waiting.get(deliverSlot);
      next;
      next = waiting.get(deliverSlot)
    ) {
      waiting.delete(deliverSlot);
      deliverSlot++;
      deliver(next.d, next.outcome);
    }
  };
  const newDeferred = (): { d: QuickJSDeferredPromise; slot: number } => {
    const d = ctx.newPromise();
    outstanding.add(d);
    return { d, slot: nextSlot++ };
  };

  const runCall = async (call: AgentCall): Promise<string> => {
    const prior = replaying ? earlier.get(call.index) : undefined;
    if (
      replaying &&
      prior &&
      prior.key === call.key &&
      prior.status === "done"
    ) {
      replayed++;
      record({
        index: call.index,
        key: call.key,
        label: call.label,
        phase: call.phase,
        status: "done",
        result: prior.result,
        replayed: true,
      });
      return JSON.stringify(prior.result ?? null);
    }
    replaying = false;
    if (o.signal?.aborted || finished)
      throw new StopError("the run was stopped");
    if (o.holdOnBudget && o.budgetUsd !== undefined && spent >= o.budgetUsd) {
      finish("held", {
        error: `the run spent $${round6(spent)} of its budget of $${o.budgetUsd}`,
      });
      throw new StopError("the run is held for its budget");
    }
    running++;
    ran++;
    let cost = 0;
    try {
      let repair: AgentCall["repair"];
      for (let attempt = 0; ; attempt++) {
        const answer = await o.agent(repair ? { ...call, repair } : call);
        const c = Number(answer?.costUsd ?? 0);
        if (Number.isFinite(c) && c > 0) {
          cost += c;
          spent += c;
        }
        const result = answer?.result === undefined ? null : answer.result;
        const json = JSON.stringify(result);
        if (json === undefined || byteLength(json) > limits.maxValueBytes) {
          throw new Error(
            `the result is not JSON or is over ${limits.maxValueBytes} bytes`,
          );
        }
        const problems = call.schema ? checkSchema(result, call.schema) : [];
        if (problems.length === 0) {
          record({
            ...base(call),
            status: "done",
            result,
            replayed: false,
            costUsd: cost || undefined,
          });
          return json;
        }
        if (attempt >= limits.repairAttempts) {
          throw new Error(
            `the result does not fit the schema: ${problems.join("; ")}`,
          );
        }
        repair = { attempt: attempt + 1, problems };
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (!(e instanceof StopError)) {
        record({
          ...base(call),
          status: "failed",
          error: message,
          replayed: false,
          costUsd: cost || undefined,
        });
      }
      throw e;
    } finally {
      running--;
    }
  };
  const base = (call: AgentCall) => ({
    index: call.index,
    key: call.key,
    label: call.label,
    phase: call.phase,
  });

  const reject = (message: string): QuickJSHandle => {
    const { d, slot } = newDeferred();
    queueMicrotask(() => settle(slot, d, { err: message }));
    return d.handle;
  };

  const fns: Record<
    string,
    (...args: QuickJSHandle[]) => QuickJSHandle | undefined
  > = {
    __agent: (promptH, optsH) => {
      const prompt = ctx.getString(promptH);
      let opts: Record<string, unknown>;
      try {
        opts = JSON.parse(ctx.getString(optsH)) ?? {};
      } catch {
        return reject("agent() options must be plain data");
      }
      for (const k of ["label", "class", "model", "phase"]) {
        if (opts[k] !== undefined && typeof opts[k] !== "string")
          return reject(`agent() option ${k} must be a string`);
      }
      if (
        opts.schema !== undefined &&
        (typeof opts.schema !== "object" || opts.schema === null)
      ) {
        return reject("agent() option schema must be an object");
      }
      if (nextIndex >= limits.maxCalls)
        return reject(`the run reached its cap of ${limits.maxCalls} calls`);
      if (
        !o.holdOnBudget &&
        o.budgetUsd !== undefined &&
        spent >= o.budgetUsd
      ) {
        return reject(`the run spent its budget of $${o.budgetUsd}`);
      }
      const schema = opts.schema as JsonSchema | undefined;
      const cls = opts.class as string | undefined;
      const model = opts.model as string | undefined;
      // Index and key are given now, in the order the script makes the calls.
      const key = callKey(previousKey, prompt, cls, model, schema);
      previousKey = key;
      const call: AgentCall = {
        index: nextIndex++,
        key,
        prompt,
        label: opts.label as string | undefined,
        class: cls,
        model,
        schema,
        phase: (opts.phase as string | undefined) ?? currentPhase,
      };
      const { d, slot } = newDeferred();
      // Start after the current slice of script work, so the agent never runs inside it.
      Promise.resolve()
        .then(() => runCall(call))
        .then(
          (ok) => settle(slot, d, { ok }),
          (e) =>
            settle(slot, d, {
              err: e instanceof Error ? e.message : String(e),
            }),
        );
      return d.handle;
    },
    __phase: (titleH) => {
      const title = ctx.getString(titleH);
      if (meta?.phases?.length && !meta.phases.some((p) => p.title === title)) {
        return ctx.newString(`phase "${title}" is not in meta.phases`);
      }
      currentPhase = title;
      return ctx.newString("");
    },
    __log: (textH) => {
      const line = ctx.getString(textH);
      logs.push(line);
      o.onLog?.(line);
      return undefined;
    },
    __budget: () =>
      ctx.newString(
        JSON.stringify({
          calls: nextIndex,
          running,
          cap: limits.maxCalls,
          spentUsd: spent,
          budgetUsd: o.budgetUsd ?? null,
        }),
      ),
    __meta: (jsonH) => {
      let value: unknown;
      try {
        value = JSON.parse(ctx.getString(jsonH));
      } catch {
        return ctx.newString("meta must be plain data");
      }
      const problem = checkMeta(value);
      if (problem) return ctx.newString(problem);
      meta = value as WorkflowMeta;
      return ctx.newString(o.metaOnly ? META_READ : "");
    },
    __done: (jsonH) => {
      const json = ctx.getString(jsonH);
      if (byteLength(json) > limits.maxValueBytes) {
        finish("failed", {
          error: `the script's result is over ${limits.maxValueBytes} bytes`,
        });
      } else {
        finish("done", { result: JSON.parse(json) });
      }
      return undefined;
    },
    __fail: (msgH) => {
      const message = ctx.getString(msgH);
      if (o.metaOnly && meta && message.includes(META_READ)) finish("done", {});
      else finish("failed", { error: message });
      return undefined;
    },
  };
  for (const [name, fn] of Object.entries(fns)) {
    ctx.newFunction(name, fn).consume((h) => ctx.setProp(ctx.global, name, h));
  }

  if (evalStep(PRELUDE, "prelude.js") && evalStep(wrapped, "workflow.js")) {
    if (evalStep(`__begin(${JSON.stringify(argsJson)})`, "begin.js")) drain();
  }
  return done;
}
