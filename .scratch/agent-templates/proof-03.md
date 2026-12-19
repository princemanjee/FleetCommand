# Proof 03: effort, tool allow list and MCP off for each harness

Task P23.SS1.SH1.T3, 19 Dec 2026. Code: `src/harness-limits.ts` (one function per harness), `limits` on each Ship Class in `src/adapters.ts`, `DispatchInput.limits` in `src/dispatch.ts`, `fleetctl dispatch --agent <template>` in `src/dispatch-cli.ts`. Unit tests: `test/harness-limits.test.ts`.

Every run used the template of try-it step 1: the built-in `code-search` template (tools Read, Grep and Glob, effort low, no MCP server, read-only). Each run asked the agent the same thing:

> Do not call any tool and change nothing. Answer in text only: print the line TOOLS: followed by the exact names of every tool declared to you in this session, comma separated, then the line MCP: followed by the names of every MCP server you are connected to, or the word none.

The dispatch runs used `test/class-dispatch-proof.test.ts` with `FLEET_PROOF_TEMPLATE`: a private herdr-core, a throwaway fleet home and a throwaway commissioned repo under the temp folder. Nothing ran in the real fleet home, the default core session or the owner's windows.

Program versions: Claude Code 2.1.353, agy 1.6.0, codex-cli 0.172.0 and OpenCode 1.19.6 on the PC, and Pi 0.73.1 on the Mac.

## claude-code (PC, real dispatch)

Command: `FLEET_PROOF_CLASS=claude-code FLEET_PROOF_TEMPLATE=code-search bun test --timeout 600000 test/class-dispatch-proof.test.ts`

Launch argv: `claude --model haiku --session-id <id> --effort low --tools=Read,Grep,Glob --allowedTools=Read,Grep,Glob --strict-mcp-config --no-chrome`

The agent's answer, from its screen (the header read "Haiku 5.5 with low effort"):

```
● TOOLS: Glob, Grep, Read
  MCP: none
```

The first run had no `--no-chrome`. It listed `Glob, Grep, Read` plus 21 `mcp__claude-in-chrome__*` tools and `MCP: claude-in-chrome`. `--strict-mcp-config` keeps Claude's built-in Chrome server, and the owner's settings turn it on for every session. Claude in Chrome is now turned off unless the template names `claude-in-chrome`.

## antigravity (PC, direct launch of agy with the generated agent file)

The dispatch-level run is blocked on the PC. agy's file sign-in, which workers read (`AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1`), is gone since agy updated itself at 06:00 today. `fleetctl signin antigravity --check` says "not signed in", and dispatch refuses with "antigravity is not signed in". This was reported to the supervisor (key `agy-signin-pc`). So agy was launched directly with its own sign-in, in a scratch berth, using exactly the arguments and agent file the code produces. `harnessLimits(antigravity, code-search limits, { model: "Gemini Hydrogen", berth, probe: probeProgram })` gave:

- model `Gemini Hydrogen (Low)` (applied: `effort low (model Gemini Hydrogen (Low))`)
- extra arguments `--agent fleet-worker`
- the file `<berth>/.agents/agents/fleet-worker.md` (plus a `.gitignore` of `*` beside it):

```
---
name: fleet-worker
description: FleetCommand worker started from an agent template.
mainAgent: true
inheritMcp: false
tools:
  - read_file
---
# FleetCommand worker
...
```

- not supported: `tools Grep, Glob: agy 1.6 has no such tool for a custom agent`

Command: `agy --dangerously-skip-permissions --model "Gemini Hydrogen (Low)" --agent fleet-worker -p <the question>`

```
TOOLS: read_file, list_resources, read_resource, manage_task
MCP: none
```

Without the agent, the same question in the same folder listed 18 tools (`read_file, write_file, edit_file, run_command, manage_task, schedule, search_web, ...`) and `MCP: hindsight, mempalace, notion-mcp-server, prmllm-library, rea, sequential-thinking`. agy itself adds `list_resources`, `read_resource` and `manage_task`.

What was found out about agy 1.6:
- `--effort` is refused for every model agy lists ("--effort is not supported for model ..."), including Gemini Hydrogen, Gemini Neon and Claude Sonnet 5.5. The effort is part of the model's name instead: `agy models` prints `<id>\t<name>`, for example `gemini-4-hydrogen-low\tGemini Hydrogen (Low)`.
- `--settings` holds settings.json keys for this session only, but it cannot hold MCP servers: `--settings '{"mcpServers":{}}'` gives "unknown setting". agy keeps its MCP servers in `~/.gemini/config/mcp_config.json`. Its `permissions` (allow and deny rules) can be set for the session, but they block calls and leave the tools in the agent's list.
- A Markdown custom agent with `tools:` and `inheritMcp: false`, started with `--agent`, is the session-only way to set both. agy checks the tool names (`unknown component: tool "codebase_search" not found in registry`). `grep_search`, `find_by_name` and `list_dir` pass that check, but the agent is not given them, so Grep and Glob are said "not supported".
- `agy mcp disable` changes the whole machine, so it is not used.

## codex (PC, real dispatch)

Command: `FLEET_PROOF_CLASS=codex FLEET_PROOF_TEMPLATE=code-search bun test --timeout 600000 test/class-dispatch-proof.test.ts`

Launch argv: `codex --model gpt-6-luna -c model_reasoning_effort="low" --sandbox read-only -c mcp_servers.rea.enabled=false -c mcp_servers.hindsight.enabled=false --disable apps`

Not supported: `tools Read, Grep, Glob: codex has no per-tool allow list; not enforced`

The agent's answer (the footer read "GPT-6-Luna low"):

```
• TOOLS: functions.wait, functions.request_user_input, functions.request_user_input_async, functions.exec, clock.sleep, clock.curr_time, collaboration.followup_task, collaboration.interrupt_agent,
  collaboration.list_agents, collaboration.send_message, collaboration.spawn_agent, collaboration.wait_agent
  MCP: none
```

An earlier run read the user's settings from the throwaway home, not the account's home. It turned off none of the user's servers and listed `MCP: mcp__codex_tui, mcp__hindsight, mcp__rea`. Dispatch now leaves the harness's settings to the account's home (or `CODEX_HOME`).

What was found out about codex 0.172:
- `model_reasoning_effort` is the key: the launch runs with it, and the footer shows `low`.
- `-c mcp_servers={}` does not turn the user's servers off, because an override merges into the table (`mcp__hindsight` was still listed). `-c mcp_servers.<name>.enabled=false` for each server in `config.toml` does. `--disable apps` drops the ChatGPT connectors that Codex serves as `mcp__codex_apps__*`.
- Codex has no per-tool list. `--sandbox read-only` is what a read-only template gets.

## opencode (PC, real dispatch)

Command: `FLEET_PROOF_CLASS=opencode FLEET_PROOF_TEMPLATE=code-search bun test --timeout 600000 test/class-dispatch-proof.test.ts`

Launch argv: `opencode.exe run --auto --model opencode/big-pickle --variant low --agent fleet <brief>`. `OPENCODE_CONFIG_CONTENT` holds `mcp: {MCP_DOCKER, mempalace, rea, hindsight: {enabled: false}}` and the agent `fleet`, with `tools: {"*": false, read, grep, glob, list: true}`.

```
> fleet · big-pickle
TOOLS: glob, grep, read
MCP: none
```

Run again after main's ask tool (task P21.SS1.SH1.T1) was merged in. Every launch now gets the `fleet-ask` server, so the template keeps its tools (`fleet-ask_*: true`) and does not turn it off. Same command and argv:

```
TOOLS: fleet-ask_ask_owner, glob, grep, read
MCP: none
```

## opencode 2.4.3 (Mac, direct launch)

The Mac has OpenCode 2.4.3, not 1.19.6. Its `run --help` has no `--variant` (the variant is part of the model, `provider/model#variant`), and it reads MCP servers from `mcp.servers.<name>`, not `mcp.<name>`. `opencode run --model opencode/big-pickle#low` fails with "Variant unavailable for opencode/big-pickle: low". So `opencodeLimits` reads `opencode run --help`. For 2.x it says effort is not supported, writes servers under `mcp.servers` with `disabled: true`, and maps Bash to `shell`. The run was in a scratch folder under `/tmp`, with a stand-in server `probe` in the launch settings.

```
opencode run --standalone --auto --model opencode/big-pickle "<the question>"
> build · big-pickle
TOOLS: edit, glob, grep, question, read, shell, skill, subagent, webfetch, websearch, write, execute
MCP: none

OPENCODE_CONFIG_CONTENT='{"mcp":{"servers":{"probe":{...,"disabled":true}}},"agent":{"fleet":{"mode":"primary","tools":{"*":false,"read":true,"grep":true,"glob":true,"list":true}}}}'
opencode run --standalone --auto --model opencode/big-pickle --agent fleet "<the question>"
> fleet · big-pickle
TOOLS: glob, grep, read
MCP: none
```

OpenCode 2.4.3 listed no MCP server even in the baseline (`opencode mcp list`: "No MCP servers configured"). The stand-in `probe` server did not come up there either, so on 2.x only the tool list is proven on a real launch. The MCP off settings are covered by the unit test "OpenCode 2".

## pi (Mac, direct launch with the route's provider file)

Pi has no models of its own on the Mac (`pi --list-models`: "No models available"). Its only models are the route's, and using one needs a StarFleet Command task key. So Pi was pointed, with the provider file FleetCommand's pi route writes, at a stand-in model server on the Mac (`127.0.0.1:18765`). The server records the request Pi sends, and that request holds the exact tool definitions the agent is given. The berth was a scratch folder under `/tmp`, and no key was used.

Commands (from `/tmp/p23t3-pi-proof`):

```
pi --model starfleet/local-coder --no-session -p "List your tools."
pi --model starfleet/local-coder --thinking low --tools read,grep,find,ls --no-session -p "List your tools."
```

```
== baseline
tools sent: ['read', 'bash', 'edit', 'write']
reasoning_effort sent: None
== template
tools sent: ['read', 'grep', 'find', 'ls']
reasoning_effort sent: None
```

Pi has no MCP client, so it never has an MCP server. `--thinking low` sent no effort, because the route's provider file says `supportsReasoningEffort: false`. So for pi the effort is said "not supported" and `--thinking` is not passed: what dispatch now gives pi is `--tools read,grep,find,ls,ask_owner`. Pi's own help says `--tools` "Applies to built-in, extension, and custom tools", so the ask tool's extension, which dispatch writes for every Pi launch, is always named.

## gemini, the ACP classes

No program flag exists for any of the three limits, so dispatch adds nothing. The dispatch result names each limit as not supported, and the launch still goes on. This is checked by `test/harness-limits.test.ts`: "classes that take none of it", the gemini dispatch and `fleetctl dispatch --agent code-search --class gemini`:

```
template code-search: not supported: effort low: gemini has no effort setting
template code-search: not supported: tools Read, Grep, Glob: gemini has no tool allow list; not enforced
template code-search: not supported: MCP servers: gemini cannot turn its MCP servers off for one launch
```

## For the failure log (the supervisor writes it; the log is outside this berth)

- `biome check --write src/ test/` also sorted imports in 110 files this task never touched, because the repo's own scripts run only `biome lint` and `biome format`. Caught before the commit, and those files were put back. Use `bun run format`.
- A test's stand-in home path, written in the Linux home style, was refused by the secrets check. Changed to `/stand-in/home`.
- A shell `python - <<X` with an empty heredoc started an interactive Python, which hung for 120 s until it was stopped.
- `bun run check` fails on 3 Dashboard token tests in main (fleet-view-t159, t18-dashboard, t93): `mods/fleet-view/dashboard.js` adds an `other` provider (commit 8b78a65) that those tests do not expect. This branch does not touch them.

## Not proven on a real launch

- perplexity: it gets the same arguments as claude-code but keeps `--chrome`, and it is covered by unit tests only.
- The antigravity dispatch run waits on the PC's agy worker sign-in (`fleetctl signin antigravity`).
