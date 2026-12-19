// A fake agent function for workflow scripts (task P21.SS4.SH1.T1): no model,
// no dispatch, no network. It answers each call with a result made from the
// prompt, waits a set number of milliseconds first, and keeps a log of the
// order calls started and finished in, so a test can read the order back.
//
// Prompt conventions: a prompt containing "FAIL" throws; "delay:<ms>" waits
// that long (default 1 ms); "json:<text>" answers with that JSON parsed.

import type { AgentAnswer, AgentCall, AgentFn } from "./workflow-sandbox";

export type FakeAgent = AgentFn & {
  started: string[];
  finished: string[];
  calls: AgentCall[];
};

export function makeFakeAgent(
  opts: { costUsd?: number; answer?: (call: AgentCall) => unknown } = {},
): FakeAgent {
  const started: string[] = [];
  const finished: string[] = [];
  const calls: AgentCall[] = [];
  const fn = async (call: AgentCall): Promise<AgentAnswer> => {
    const name = call.label ?? call.prompt;
    calls.push(call);
    started.push(name);
    const delay = Number(/delay:(\d+)/.exec(call.prompt)?.[1] ?? 1);
    await new Promise((r) => setTimeout(r, delay));
    finished.push(name);
    if (call.prompt.includes("FAIL"))
      throw new Error(`fake agent failed on ${name}`);
    const json = /json:(.*)$/s.exec(call.prompt)?.[1];
    const result = opts.answer
      ? opts.answer(call)
      : json !== undefined
        ? JSON.parse(json)
        : `done: ${call.prompt.replace(/\s*delay:\d+/, "")}`;
    return { result, costUsd: opts.costUsd };
  };
  return Object.assign(fn, { started, finished, calls });
}
