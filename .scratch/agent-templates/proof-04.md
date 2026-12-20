# Proof 04: a worker loads only its template's skills and the settings it needs

Task P23.SS1.SH1.T4, 19 Dec 2026. Claude Code 2.1.353 on the PC.

**Decision D-AT1.** I found no recorded answer to D-AT1 (P10.SS1.SH1.T158.D1) in this berth, in `fleetctl status` or in the inbox. The spec's recommendation is strict and the rule pack says to elect an obvious recommendation, so this is built **strict**. If the owner answered light, this needs a rework.

## What changed

- `src/harness-limits.ts`, `claudeLimits` (claude-code and perplexity, so every template launch of those classes):
  - `--setting-sources project,local`. `local` stays because the berth's guard and permission hooks are in `.claude/settings.local.json`; `--setting-sources project` alone would have dropped them.
  - `--settings <json>` with what the owner keeps from `~/.claude/settings.json` (`claudeKeptSettings`): his `hooks`, plus `attribution {commit:"", pr:""}` and `includeCoAuthoredBy:false`, which are forced even if his file says otherwise. His model, plugins and permissions do not come back.
  - `--disable-slash-commands` when the template has no skills. When it has skills, the berth's copies load (checked) and Claude Code's own bundled skills (`code-review`, `simplify`, ...) stay: they cannot be turned off separately.
- `src/dispatch.ts` passes the resolved skill names to the limits.
- `test/harness-limits.test.ts`: new and updated tests.
- Not done: antigravity, codex, opencode, gemini, pi. Their skill limits are in ticket 03's findings (berth skills only add; user skills still load). Nothing was changed for them.

## Skill list (acceptance 1)

Control, direct launch with no limits: the worker lists the owner's whole library (`prm-rules, product-management:brainstorm, write-as-prm, career-navigator:...` and more).

`--setting-sources project,local` alone: `code-review, simplify, dataviz, update-config, keybindings-help, fewer-permission-prompts, claude-approvals, loop, schedule, claude-api, workflow-authoring, run, plugin-authoring, init, security-review` (Claude's bundled ones only). With a skill `demo` in the berth's `.claude/skills`, `demo` appeared in that list. With `--disable-slash-commands` added, the same launch answered `none`, and still answered `none` with `demo` present.

Real dispatch (try-it step 1), `FLEET_PROOF_CLASS=claude-code FLEET_PROOF_TEMPLATE=code-search bun test --timeout 600000 test/class-dispatch-proof.test.ts`. Launch argv:

```
claude --model haiku --session-id <id> --effort low --tools=Read,Grep,Glob --allowedTools=Read,Grep,Glob --strict-mcp-config --no-chrome --setting-sources project,local --settings {"attribution":{"commit":"","pr":""},"includeCoAuthoredBy":false} --disable-slash-commands --mcp-config {fleet-ask}
```

Answer on the worker's screen: `SKILLS: none` and `MCP: none`.

The first run, with a loosely worded question, printed `prm-rules, write-as-prm, decide-as-prm, /code-review, /ultrareview, /fast`. Those names are in the owner's global CLAUDE.md, which still loads (instruction files are not a setting source), and `/code-review` and the others are built-in commands. It was a poor question, not a skill list; the reworded question asked for the skill tool's list and got `none`. That test's own assertion looks for `MCP:` on the answer line and failed on the first, reworded run only because I replaced its question; it is not a product failure.

## Commit with no co-author line, and the hooks (acceptance 2 and 3)

Script: a scratch home with a `settings.json` holding a hook (`UserPromptSubmit`, writes a marker) and `includeCoAuthoredBy: true`; a scratch repo whose `.claude/settings.local.json` holds a second hook. The launch arguments come from `harnessLimits` for the builder template's limits. The worker was told to append a line and commit.

| Run | Commit message | User hook ran | Berth (local) hook ran |
|---|---|---|---|
| strict (the code's arguments) | `add two` and nothing else | yes | yes |
| control: same, without `--settings` | `add two` plus `Co-Authored-By: Claude Haiku 5.5 <noreply@anthropic.com>` | **no** | yes |

The control shows the test can fail: without the passed-back settings a worker writes the co-author line and loses the owner's hook.

Limit of this proof: the owner's real `~/.claude/settings.json` on this PC holds no hooks (only `attribution`, `includeCoAuthoredBy` and display settings), so the failure-log and remember hooks named in the spec are not in it here. The code passes back whatever `hooks` the file has; the hook run above used a stand-in file. The berth's real hooks live in `.claude/settings.local.json` and are kept by `local`.

## Failures for the log

- The spec says `--setting-sources project`. Reading the berth's `.claude/settings.local.json` showed that would drop the guard and permission hooks, so the code uses `project,local`. Caught before any run.
- Twice I tried a scripted edit through a shell heredoc (a python edit, then a pointless one); the guard hook refused both, as the rule says it should. No cost beyond two calls.
- I could not find the owner's answer to D-AT1 and elected strict (see the top).
