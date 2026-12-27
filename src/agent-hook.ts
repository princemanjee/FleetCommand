// The Claude Code hooks of the two agents the owner talks to (task P30.SS2.SH4.T7): the First Mate's (`fleetctl wake hook`,
// `fleetctl wake typed`) and the Orchestrator's (`fleetctl orchestrator hook`). At a prompt the owner's own words are kept
// at once; at a stop the transcript gives the lines that came in the middle of the turn, and the answers.
import { recordChatAnswers, transcriptOf } from "./chat-answer.ts";
import { chatRoot, ensureOrchestratorHooks } from "./orchestrator.ts";
import { keepPrompt } from "./typed-lines.ts";

export async function runAgentHook(
  input: string,
  o: { home: string; who: string; err: (l: string) => void },
): Promise<void> {
  // An Orchestrator started before it had hooks gets them from the First Mate's next stop.
  try {
    ensureOrchestratorHooks(o.home);
  } catch (e) {
    o.err(
      `the Orchestrator's hooks: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
  // With no spacedock there is no chat to put a typed line in.
  let root: string | undefined;
  try {
    root = chatRoot({ fleetHome: o.home }).path;
  } catch {}
  let j: Record<string, unknown> = {};
  try {
    j = JSON.parse(input) as Record<string, unknown>;
  } catch {}
  if (root !== undefined && j.hook_event_name === "UserPromptSubmit") {
    await keepPrompt(j, { home: o.home, who: o.who, root });
    return;
  }
  const transcript = transcriptOf(input);
  if (transcript === "") return;
  for (const n of await recordChatAnswers(transcript, {
    home: o.home,
    who: o.who,
    root,
  }))
    if (n.includes("not kept")) o.err(n);
}
