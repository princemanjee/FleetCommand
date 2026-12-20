# Spec: agents built the section-13 way, from an agent template library

Task: P10.SS1.SH1.T158 (plan only; nothing here is built yet).
Rule: PRMLLMLibrary `skills/prm-rules/rule-pack.md`, section 13 "Chain of command and how agents are built" (added by P1.SS1.SH1.T22).
Tickets: `.scratch/agent-templates/issues/`, and in the plan as epic P23 (see "Tickets" below).

## 1. The owner's questions, answered

The owner, 19 Dec 2026, 02:21 and 02:23 CST.

**"Orchestrators, agents and sub agents need different thinking and effort and skill levels for their individual functions."**
Yes. Section 13 makes it a rule: before it starts, every agent and sub-agent gets six things (rank and role, provider and model, effort, skills, a tool allow list with MCP servers off unless named, and what done means), and rank sets the floor. Today FleetCommand sets one of the six on every harness (the model). Section 3 below shows each gap and the ticket that closes it.

**"Make it a rule on how agents and sub agents are programmed."**
The rule is section 13 of the rule pack. This spec puts it into code so it cannot be skipped: an agent is started only from a template that has all six fields, and dispatch refuses one that doesn't (section 6).

**"Would it save time and tokens to have a few predefined agents codified as templates for new agents?"**
Yes. Measured on 20 Dec 2026 (task P23.SS1.SH1.T9): three small scratch Tasks, each run once without a template and once from its template, on the Mac, Claude Code. The same jobs cost **82.7% fewer tokens and 93.1% less in list-price dollars** from a template; the minutes were too short to tell apart. The reasons follow the numbers.

The test run and the code search are Fighter jobs (their templates, `test-runner` and `code-search`, are Lieutenant templates, which `dispatch --agent` refuses), so both columns run them as a Fighter under the same Commander, and only the Fighter's own usage is counted (the First Mate's answer to the question of how to start them). The fix is a Commander job in both columns.

| Task | Without a template: tokens, cost, minutes | From a template: tokens, cost, minutes | Template |
| --- | --- | --- | --- |
| Test run (`bun test`, report the failure) | 274,859, $0.1548, 0.22 (Sonnet Fighter) | 36,971, $0.0021, 0.15 | `test-runner` (Haiku, low effort), as a Fighter |
| Code search (callers of `mean()`) | 276,782, $0.1585, 0.22 (Sonnet Fighter) | 47,103, $0.0017, 0.26 | `code-search` (Haiku, low effort), as a Fighter |
| Small fix (one wrong divisor) | 287,734, $0.1756, 0.26 (Sonnet Commander) | 60,993, $0.0299, 0.15 | `builder` (Sonnet, medium effort), by `dispatch --agent builder` |
| **Total** | **839,375, $0.4889, 0.70** | **145,067, $0.0337, 0.56** | |

A second reading of the first two rows, with the no-template side run as a whole Commander (the way a Task is dispatched today): test run 280,537, $0.1613, 0.18; code search 439,068, $0.1895, 0.27. Against those the template column is 85.6% fewer tokens and 93.6% less money in total.

How to read it, and what it does not show:
- **Tokens are real, cost is an estimate, minutes are noise.** Tokens are the `usage.tokens` counts (input, output, cache read, cache write). Cost is `rowCost` in `src/usage.ts` (list price; the plan's own price table, Sonnet 5.5 and Haiku 5.5), not a bill. Every run took 9 to 16 seconds, so the 0.15 to 0.27 minute differences are within what one run to the next varies; nobody should read "20% faster" from them. Each pair ran once (n = 1).
- **Where the saving is.** Most of every run is cache read: the same system prompt sent again each turn. A run without a template read about 57,000 tokens of context per turn (the harness's user skills, plugin skills and MCP servers); the `builder` run read about 13,000 per turn, with the same model. That is reason 2 below, measured. The Haiku Fighters add the model price (reason 1): about $0.002 each.
- **Fighters are not free, in either column.** All four Fighters answered correctly (the failing test; the call sites with line numbers). They ran inside the `builder` Commander's copy, which spent extra turns reading their reports (about 50,000 tokens for each pair of Fighters). That cost is the same whether the Fighter has a template or not, so it is left out of both columns, as the First Mate asked; it is still there in the Commander's ledger (`fleetctl usage --task P1.SS1.SH1.T6` printed 164,130 after the four Fighters).
- **Same answer, different setup.** The no-template Fighters did the same job in the same copy with `--model sonnet` and no `--agent`, which is how a Fighter started before templates ran. They took 4 turns each, as the template ones did (3 and 4), so the template did not change what the agent did, only what it carried and which model it ran on.
- **No template through dispatch no longer exists.** `fleetctl dispatch` now falls back to `builder` (with the harness limits) when no template is named, so "as today" was run with a build from before the limits (commit `c55ae00d`, the merge of ticket 02). The `builder` run is the first one that is both from a template and from today's dispatch.
- **A gap found:** a Fighter has no `ship.session` record, so the ledger holds no `usage.tokens` for it and `fleetctl usage --task <target>` says `no usage.tokens records`; `fleetctl usage backfill` writes none. Its numbers above come from the Claude Code session file (below). Fighter tokens are therefore missing from the Spend panel's per-Task sums.
- **One machine and one setup.** The Mac Studio, whose Claude Code has the owner's user skills, plugins and MCP servers. The saving from "less loaded into every turn" scales with how much a machine loads; a machine that loads more (reason 2 below counts about 400 skills and 20 MCP servers on the PC) may show more. That was not measured.

Commands and run ids. The scratch repo was `/private/tmp/claude-501/s/624305549513/scratchpad/scratch-repo` (commissioned, six Tasks, `bun test` with one failing test); its ledger is kept in `.scratch/agent-templates/proof-09/scratch-events.jsonl`. `<R>` is the scratch repo. The script is `dev/measure-template-savings.ts` (`ledger` mode reads the same `usage.tokens` records `fleetctl usage` prints; minutes run from `ship.dispatch` to the first `done` report):

| Run | Started with | Terminal, Claude session | Numbers from |
| --- | --- | --- | --- |
| Test run, no template (Fighter) | `fleetctl fighter launch --target P1.SS1.SH1.T6.TG3 --parent t2j8 --files src/calc.ts --shared --model sonnet` | t2jx, `f6fc0836-7809-452f-bf3c-a1bd8d980d5e` | `bun dev/measure-template-savings.ts transcript <S>/f6fc0836-7809-452f-bf3c-a1bd8d980d5e.jsonl`, where `<S>` is `~/.claude/projects/-private-tmp-claude-501-s-624305549513-scratchpad-scratch-repo--fleet-spacedock-cmd-P1-SS1-SH1-T6` |
| Code search, no template (Fighter) | `fleetctl fighter launch --target P1.SS1.SH1.T6.TG4 --parent t2j8 --files src/report.ts --shared --model sonnet` | t2jz, `2d87de6c-87c1-40be-bb9c-5d578bfec75c` | the same command with that session file |
| Test run, whole Commander (second reading) | old build (`c55ae00d`): `bun src/cli.ts dispatch P1.SS1.SH1.T1 --repo <R> --model sonnet --no-window` | t2j4, `29a066a0-f85b-48f7-8b89-65988f714f36` | `fleetctl usage --task P1.SS1.SH1.T1 --repo <R>`; `bun dev/measure-template-savings.ts ledger <R> P1.SS1.SH1.T1` |
| Code search, whole Commander (second reading) | the same, Task `P1.SS1.SH1.T2` | t2j6, `66222fa9-5524-4d87-8af3-f186ec2dd19e` | `fleetctl usage --task P1.SS1.SH1.T2 --repo <R>` |
| Small fix, no template | the same, Task `P1.SS1.SH1.T3` | t2j2, `19506d2d-8cae-428f-8229-65faf1c5ea2d` | `fleetctl usage --task P1.SS1.SH1.T3 --repo <R>` |
| Small fix, `builder` | `fleetctl dispatch P1.SS1.SH1.T6 --agent builder --no-window` | t2j8, `37c294df-ed48-4b5d-aedd-f18e08827ac5` | `fleetctl usage --task P1.SS1.SH1.T6 --repo <R>` printed 60,993 tokens (4 turns) when the run reported done; it now prints a larger number, because the Commander went on to read the Fighters' reports (turns 5 onward). `bun dev/measure-template-savings.ts ledger <R> P1.SS1.SH1.T6 4` gives the 60,993 |
| Test run, `test-runner` | `fleetctl fighter launch --target P1.SS1.SH1.T6.TG1 --parent t2j8 --agent test-runner --files src/calc.ts --shared` | t2jn, `93a51ce6-397c-4eed-a278-0815462a3516` | `bun dev/measure-template-savings.ts transcript ~/.claude/projects/-private-tmp-claude-501-s-624305549513-scratchpad-scratch-repo--fleet-spacedock-cmd-P1-SS1-SH1-T6/93a51ce6-397c-4eed-a278-0815462a3516.jsonl` |
| Code search, `code-search` | `fleetctl fighter launch --target P1.SS1.SH1.T6.TG2 --parent t2j8 --agent code-search --files src/report.ts --shared` | t2jq, `8fc9b0a1-7865-4fb8-8d7e-e77b8c116ebe` | the same command with that session file |

The no-template runs used the Task's own dispatch with no `--agent`, so they carried no effort, tool list or MCP limit (the old build sets none). The Fighter runs happened with the bug put back into the Commander's copy first, so the test run had a failure to report.

Why it saves, in the order of the original three reasons:
1. *Right-sized model and effort.* Most worker tokens go to model and effort. Today a Commander gets whatever model is passed (or the harness default) at the harness's default effort. A test runner on Haiku at low effort costs a small fraction of the same job on Opus at high effort. Templates make the cheap choice the default for narrow jobs.
2. *Less loaded into every turn.* A Claude Code worker started today loads every user skill and plugin skill listed on this PC (about 400 entries, each name and description sent on every turn) and every MCP server in the user settings (about 20 servers in this session, with hundreds of tool definitions). A template loads only its own skills and the MCP servers it names. This is the biggest saving, and it applies on every turn of every worker.
3. *No brief written from scratch.* The First Mate picks a template by name instead of writing role, model, skills and limits into each brief, and every agent of a kind starts the same way.

**"Do we already have a library of those agents that we've built (DBA, front end, IAM, security, Docker, Compose expert)?"**
No. What exists today:
- The agent roster (`fleetctl agent join|set|card`, `src/roster.ts`, kept in the fleet home's `agents.json`) holds one card: `first-mate` (risk high, no role, no class, no skills).
- Two personal Claude Code agents in the owner's `~/.claude/agents/` on the PC (`prose-deduplicator`, `substack-paper-publisher`). Neither is a FleetCommand worker role.
- The `pl-*` prompt-library plugins (`pl-architecture-infra:devops-engineer`, `pl-security:cyber-security-specialist`, `pl-marketing-brand:seo-specialist` and others) are skills, not agents. They do not set a model, effort, tools or done. The starter templates below use them as skills.

**"Is there a list of those agents published in the docs page?"**
No. Neither the manuals site (`docs/manuals/`, built by `bun run docs:site`) nor the Pages site lists any agents. Ticket 08 adds a generated "Agents" manual that lists every template and its fields.

## 2. Words

- **Agent template**: one file in the repo that holds the six section-13 fields for one kind of agent (for example `database`). It is not a running agent and not a roster card.
- **Agent card** (exists): a named agent in the roster. A card may name the template it is built from (ticket 05).
- **Rank** (exists, D4): First Mate, Captain, Commander, Lieutenant (flies a Fighter). A template's rank says who may start it: the First Mate dispatches Commander templates; a Commander starts Lieutenant templates as Fighters.

## 3. What dispatch sets today, by harness

Read from `src/adapters.ts` (the `SHIP_CLASSES` table), `src/dispatch.ts` and `src/fighter.ts` on branch `fleet/cmd/P10.SS1.SH1.T158` (main at 678d7e2). The program flags were read from the programs installed on the PC, 19 Dec 2026: Claude Code 2.1.353, agy 1.6.0, codex-cli 0.172.0, OpenCode 1.19.6, Gemini CLI 0.71.1. Pi is not installed on the PC; its row comes from the adapter only.

| Field | What FleetCommand does today |
|---|---|
| 1. Rank and role | Labels only: a Commander's terminal is `fleet.role` commander; a Fighter's is `fleet.rank=lieutenant`. No one-sentence role. The roster card's `role` field is free text and dispatch does not read it. |
| 2. Provider and model | Set on every harness through `modelFlag` (`--model`), from `dispatch --model` / `fighter launch --model`. When none is given, the harness picks its own. The class comes from `--class`. |
| 3. Effort | Never set, on any harness. |
| 4. Skills | Skills named on the Task (`plan --skills`) or on the assignee's card are looked up in the skills library and copied into the berth (`.claude/skills` or `.agents/skills`). Dispatch refuses a missing skill. But the worker still loads every user and plugin skill too, so this adds skills without limiting them. Plugin skill names (`plugin:skill`) are refused as invalid names (`SAFE_SKILL_NAME` in `src/skills.ts`). |
| 5. Tools and MCP | No tool allow list on any harness. MCP: one server can be added per launch (`mcpServer` on claude-code and codex, used by REA), but the user's own MCP servers are never turned off. A claude-code worker loads all of them. |
| 6. What done means | The brief's "Definition of done" block, which points at the Task description. Nothing checks that the Task has try-it steps. |

What each harness can take (the flags the programs offer):

| Harness (Ship Class) | Effort | Tool allow list | MCP off unless named | Skills limited to the template's |
|---|---|---|---|---|
| claude-code | `--effort low\|medium\|high\|xhigh\|max` | `--tools <list>` (built-in tools available) and `--allowedTools` (patterns, for example `Bash(bun test:*)`) | `--strict-mcp-config` with `--mcp-config` per named server (FleetCommand already builds `--mcp-config` in `claudeMcp`) | `--setting-sources project` drops user settings and plugins; see decision D-AT1 |
| perplexity (claude in Chrome) | as claude-code | as claude-code, plus the Chrome tools | as claude-code | as claude-code |
| antigravity (agy) | `--effort none\|low\|medium\|high\|xhigh\|max` | No tool flag. `--settings <json>` takes session-only settings; whether it can hold a tool allow list is checked in ticket 03. Today it runs with `--dangerously-skip-permissions`. | `agy mcp disable` is machine-wide, so it is not used. A session-only `--settings` value is checked in ticket 03. | `--disable-slash-commands` turns off skill expansion only in print mode; checked in ticket 03 |
| codex | `-c model_reasoning_effort=<level>` (config override; key confirmed in ticket 03) | No per-tool list. A read-only job runs with `--sandbox read-only`. | `-c` overrides of `mcp_servers` for this launch (FleetCommand already writes `mcp_servers.<name>` in `codexMcp`); turning the user's servers off is confirmed in ticket 03 | berth `.agents/skills`; user skills still load (ticket 03) |
| opencode | `--variant <level>` (provider-specific) | `--agent <name>`, with the agent's tool switches written into the launch settings the route already writes | the same launch settings, with no `mcp` entries | the same launch settings |
| gemini | none in 0.71.1 | settings `coreTools` / `excludeTools` | settings | not offered |
| pi | none known | none known | none | none |

Gemini is set aside by the owner (2026-11-28), so it gets no work beyond saying "not supported". Pi is checked on the Mac in ticket 03.

## 4. The template library

### Where it lives (elected, obvious)

- One file per template: `agents/templates/<slug>.toml` in this repo. TOML because FleetCommand already reads it for the charter (`src/toml.ts`).
- The templates are built into `fleetctl`, like the insignia, so every project and machine has the same library without copying files. A project may add or override templates in `<repo>/.fleet/agents/<slug>.toml`. The repo's own copy wins over the built-in one with the same slug, and `fleetctl agent template list` says which copy was used.
- Everything is generated by a script that can be rerun (rule 6.10): the docs page (ticket 08) and the built-in copy (ticket 01) come from the TOML files, never written by hand.

### The fields

```toml
# agents/templates/database.toml
slug = "database"
title = "Database agent"
rank = "commander"            # commander | lieutenant | captain | first-mate
role = "Database agent: designs schemas, writes migrations and queries for {task}, and proves them on a local database."
class = "claude-code"         # a Ship Class from SHIP_CLASSES
model = "sonnet"              # must be a model of that class
effort = "medium"             # low | medium | high (xhigh, max allowed for first-mate only)
skills = ["supabase:supabase-postgres-best-practices", "mattpocock-skills:tdd"]
machines = []                 # empty: any; ["mac"] for Docker and local models (rule pack section 7)

[tools]
allow = ["Read", "Edit", "Write", "Grep", "Glob", "Bash"]
mcp = []                      # MCP servers this agent gets; everything else is off
read_only = false             # true: refuse any harness that cannot enforce a read-only tool list

[done]
checked_by = "the First Mate"        # who accepts it
steps = "The Task's Try it steps, run in the berth against the local database; bun run check passes."

[brief]
# Extra craft lines put into the brief under "How you are built".
lines = [
  "Never write to a production database; use the local one.",
  "Every migration has a down step and a test.",
]
```

All of `slug`, `rank`, `role`, `class`, `model`, `effort`, `skills` (may be empty only for a Lieutenant), `tools.allow`, `tools.mcp` (may be empty) and `done.steps` are required. `{task}` in `role` is replaced by the Task's title at dispatch.

### The starter set

Models and effort follow section 13: Opus for judgement and rules, Sonnet for ordinary building with tests, Haiku for mechanical or read-only work, Antigravity for research and writing, local models for data entry. Rank sets the floor.

| Slug | Rank | Harness, model | Effort | Skills | Tools (MCP) | Notes |
|---|---|---|---|---|---|---|
| `builder` | Commander | claude-code, sonnet | medium | mattpocock-skills:tdd | default edit set (none) | The general template, used when no other fits |
| `database` | Commander | claude-code, sonnet | medium | supabase:supabase-postgres-best-practices, mattpocock-skills:tdd | edit set (none; supabase MCP only when the Task names it) | No production writes |
| `front-end` | Commander | claude-code, sonnet | medium | frontend-design:frontend-design, design-taste-frontend, modern-web-guidance:modern-web-guidance, chrome-devtools-mcp:chrome-devtools | edit set (chrome-devtools for the check) | Opus when the Task is a design judgement (`--model opus` on dispatch) |
| `back-end` | Commander | claude-code, sonnet | medium | mattpocock-skills:tdd, mattpocock-skills:codebase-design | edit set (context7) | |
| `iam` | Commander | claude-code, opus | medium | pl-security:cyber-security-specialist, pl-architecture-infra:it-architect | edit set (none) | Access design is judgement; no real keys, only `fleetctl secret` |
| `security-review` | Commander | claude-code, opus | high | pl-code-review:code-reviewer, pl-security:cyber-security-specialist, pl-security:large-language-models-security-specialist | Read, Grep, Glob, `Bash(git diff:*)`, `Bash(git log:*)` (none); read_only | Reports findings; changes nothing |
| `docker-compose` | Commander | claude-code, sonnet | medium | pl-architecture-infra:devops-engineer | edit set (none) | Machines: Mac only (rule pack section 7) |
| `release-devops` | Commander | claude-code, sonnet | medium | pl-architecture-infra:devops-engineer, engineering:deploy-checklist | edit set (none) | Never GitHub Actions; build locally |
| `researcher` | Commander | antigravity, Gemini Hydrogen | medium | mattpocock-skills:research | read and web search (context7); read_only | Reports with sources |
| `marketing` | Commander | antigravity, Gemini Neon | medium | pl-marketing-brand:salesperson, pl-marketing-brand:social-media-manager, pl-marketing-brand:seo-specialist, write-as-prm | documents and web search, no code tools (none) | A product's own field only when the Task names that product |
| `docs-writer` | Commander | antigravity, Gemini Neon | medium | pl-nonfiction-writing:tech-writer, engineering:documentation, humanizer | edit set (none) | Docs generated from source are changed in their source |
| `captain` | Captain | claude-code, opus | high | mattpocock-skills:grilling, mattpocock-skills:domain-modeling, superpowers:writing-plans | fleetctl plan and dispatch only, no code edits (none) | Big Ships only |
| `test-runner` | Lieutenant (Fighter) | claude-code, haiku | low | mattpocock-skills:tdd | Read, Grep, `Bash(bun test:*)`, `Bash(bun run check:*)` (none); read_only | Reports failures to its Commander |
| `code-search` | Lieutenant (Fighter) | claude-code, haiku | low | none | Read, Grep, Glob (none); read_only | Finds callers, files, uses |
| `data-entry` | Lieutenant (Fighter) | opencode, `omniroute/local-coder` (OmniRoute picks oMLX or Ollama) | low | none | edit set inside the berth; no network (none) | Machines: Mac only (local models run on the Mac only); its Commander reads its diff |

The First Mate itself is not dispatched, so it gets no template file. Its fields stay in the supervisor contract.

## 5. How an agent is started from a template

- **Commander**: `fleetctl dispatch <task> --agent <slug>`. Without `--agent`, dispatch uses the Task's `agent` field (`fleetctl plan set <task> --agent <slug>`). `--class` and `--model` still override the template for one run, but only to a class and model the template allows (ticket 05). The brief gets a block "How you are built" with the six fields, filled from the template.
- **The First Mate picks one per Task** (elected, obvious): when it adds or plans a Task, it sets `agent`. `fleetctl plan add` suggests one from the Task's title and skills, and the First Mate confirms or changes it. A one-time backfill sets `agent` on every open Task (ticket 07). The supervisor contract gets the rule.
- **Fighter**: a Commander runs `fleetctl fighter launch --target <id> --agent <slug>`. Only Lieutenant templates are accepted. The Commander's brief lists the Fighter templates it may use (ticket 06).
- **Roster cards** (elected): a card may name a template (`fleetctl agent card <name> --template <slug>`). A Task assigned to that card uses the card's template unless the Task names its own.

## 6. Checks

- `fleetctl agent template check [slug]` (and inside `bun run check` through a test) refuses a template that:
  - is missing any required field;
  - has a model its class does not have, or an effort the harness cannot take;
  - names a skill that does not exist in the skills library on the machine it is checked on, including plugin skills. A `plugin:skill` name is found at any depth under the plugin's `skills/` folder, in `~/.claude/plugins/cache/<marketplace>/<plugin>/<version>/skills/` (for example `mattpocock-skills/1.3.1/skills/engineering/tdd/SKILL.md`) or in `~/.claude/plugins/synced/<id>/<plugin>/skills/` (the `engineering` plugin lives there). A built-in command such as `security-review` is not a skill file and cannot be named. Machines differ, so the check also runs at dispatch on the target machine (dispatch already refuses a missing skill);
  - names an MCP server FleetCommand does not know;
  - is `read_only` with a write tool on its list.
- `fleetctl lint skills` already checks skills named on Tasks and cards. It also checks templates.
- Dispatch refuses, before anything is created, and says why and what to run:
  - no template (no `--agent`, no Task `agent`, no card template), once the backfill (ticket 07) is done; until then it uses `builder` and says so;
  - an unknown template, or one that fails the check;
  - a Lieutenant template for a Commander, or a Commander template for a Fighter;
  - a `read_only` template on a harness that cannot enforce a read-only tool list;
  - a template whose `machines` excludes the target machine;
  - a Task with no try-it steps in its description (field 6).

## 7. Decisions

Elected (obvious; recorded here, not asked):

| Id | Question | Choice | Why |
|---|---|---|---|
| E1 | File format and place | TOML, `agents/templates/<slug>.toml`, built into fleetctl; per-repo overrides in `.fleet/agents/` | The charter is TOML already; every project gets the same library |
| E2 | Docs page | A generated "Agents" manual, `docs/manuals/agents/README.md`, in the manuals site; a test fails when it is stale | Rule 6.10; the manuals site is what docs auto-publish sends |
| E3 | Effort per harness | claude-code and perplexity `--effort`, agy `--effort`, codex `model_reasoning_effort`, opencode `--variant`; gemini and pi say "not supported" in the dispatch result | The flags exist in the installed programs |
| E4 | Tool lists a harness cannot enforce | Written into the brief and marked "tools not enforced" on the run; a `read_only` template refuses that harness | Read-only jobs are where enforcement matters |
| E5 | Who picks | The First Mate per Task; plan add suggests; a Commander picks Fighter templates | The brief's own words |
| E6 | Task with no template | `builder` with a warning until the backfill is done; refused after | Refusing on day one would stop every open Task |
| E7 | Plugin skill names | Allowed as `plugin:skill`, resolved in the plugin cache | Most craft skills in section 13 are plugin skills |

Asked on the Decisions page:

- **D-AT1 (on the Decisions page as P10.SS1.SH1.T158.D1): how strictly a worker's skills and settings are limited.** Claude Code loads every user skill, plugin and user setting unless launched with `--setting-sources project`. Turning that off sends the fewest tokens and matches "never load a skill just in case". But it also drops the user-level settings a worker relies on today (no Claude co-author line, the failure-log and remember hooks), so dispatch would have to pass those back with `--settings`. Recommended: strict. Tickets 04 and 09 wait on this answer.

## 8. Tickets

In the plan as epic P23, "Agents built the section-13 way, from an agent template library", feature P23.SS1, sprint P23.SS1.SH1. Ticket files are in `.scratch/agent-templates/issues/`, each with its try-it steps. They are generated from `tickets.json` by `bun .scratch/agent-templates/make-tickets.ts --root <repo> --machine <sector>` (rerunnable; made ids are kept in `plan-ids.json`; `--sync` updates titles and descriptions).

| # | Plan Task | Ticket | After | Harness, model |
|---|---|---|---|---|
| 01 | P23.SS1.SH1.T1 | Template format, loader and `fleetctl agent template list\|show\|check` | none | claude-code, sonnet |
| 02 | P23.SS1.SH1.T2 | The starter library (15 templates) | 01 | antigravity, Gemini Neon |
| 03 | P23.SS1.SH1.T3 | Effort, tool allow list and MCP off for each harness | 01 | claude-code, opus |
| 04 | P23.SS1.SH1.T4 | Skills and settings limited to the template's (blocked until D-AT1 is answered) | 03 | claude-code, opus |
| 05 | P23.SS1.SH1.T5 | `dispatch --agent`, the Task `agent` field, the brief block and the refusals | 01, 03 | claude-code, sonnet |
| 06 | P23.SS1.SH1.T6 | Fighters from Lieutenant templates | 05 | claude-code, sonnet |
| 07 | P23.SS1.SH1.T7 | The First Mate picks a template per Task, with a backfill | 02, 05 | claude-code, sonnet |
| 08 | P23.SS1.SH1.T8 | Generated Agents manual on the docs site | 02 | antigravity, Gemini Neon |
| 09 | P23.SS1.SH1.T9 | Measure tokens and time with and without a template | 04, 05 | claude-code, sonnet |
