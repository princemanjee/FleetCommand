# Spec: services per machine, agent limits per machine, agent settings and an agent builder

Task: P10.SS1.SH1.T170 (plan only; nothing here is built yet).
Tickets: `.scratch/settings-agents/issues/`, and in the plan as one epic (see section 8).
Mock-ups: `.scratch/settings-agents/mockups/` (SVG; open them on GitHub or in a browser).

## 1. What the owner asked

The owner, 19 Dec 2026:

- 14:34: "settings should get an expanded interface to allow the user to configujre which machine hhosts which services, to place limits on agents per machine, maybe a config page for agents , an agent builder so that someone can build an agent with preconfigured tools or skilols etc"
- 14:35: "those are all seperate reqwuests does not mean all of those requests should live on one page, they should be built and placed where it makes the most sense"

So this is four features, each placed where it fits in FleetView:

1. **Which machine hosts which service** (the live store, OmniRoute, the Docker services, the watcher, and the rest).
2. **Agent limits per machine** (today the charter's `[director]` caps and spawn order).
3. **Agent settings** (a template's model, effort, tools, skills, MCP servers).
4. **An agent builder** that makes a new agent from preset tools and skills, building on the 15 agent templates (epic P23).

## 2. Where each one lives (mock-up 1)

![placement](mockups/1-placement.svg)

| Feature | Place | Why |
|---|---|---|
| 1. Services | Machines > **Services** (one table, service by host) and a **Services** tab on each machine's page | A service runs on a machine |
| 2. Limits, per machine | Each machine's page, **Settings** tab: "Agents on this machine" | The numbers belong to that machine |
| 2. Limits, fleet caps | Agents > **Limits** | Caps per model count agents across every machine |
| 3. Agent settings | Agents > **Templates** (list and detail) | A template is the recipe agents are built from |
| 4. Agent builder | **New agent** button on Agents > Templates | It makes a new template; it is not a page of its own |

The Settings page keeps only how FleetView looks and behaves on this computer. The owner confirmed these places in D1 (section 7).

## 3. What exists today

Read on branch `fleet/cmd/P10.SS1.SH1.T170` (main at c0765f88), 19 Dec 2026.

### Services

- `fleetctl services check|ensure|install` (`src/services-cli.ts`, `src/mac-services.ts`, task P10.SS1.SH1.T116) reads one file, `<fleet home>/mac-services.json` (example: `examples/mac-services.json`). It lists the Mac's services only, each with a probe and a keeper: Docker Desktop, oMLX, OmniRoute, the fleet watcher, the Gambit and APEX NULL lobbies and sites, two Supabase stacks, hindsight, Open WebUI, Guacamole and the Linux containers. The watcher runs the check every five minutes and posts what is down to the owner's team chat.
- No file says which machine hosts a service. The Mac is implied by the file's name.
- The **plan home** is already a one-host service with a setting: the fleet setting `plan_home_sector`, set on every connected machine by `fleetctl plan home <sector>`.
- The **live store** (epic P26) is planned, not built. ADR 0012 (on branch `fleet/cmd/P10.SS1.SH1.T166`) records the owner's D6: "On the Mac in Docker, one copy restarted by Docker; the PC and ROG reach it over the network they already use", and rules out "A store on the PC or the ROG".
- Rule pack section 7: "Docker and containers run on the Mac only. Local models run on the Mac first".
- Each machine runs its own watcher (`fleetctl watch`, kept by `watch --ensure`).

### Agent limits

- The charter's `[director]` table (`src/director-charter.ts`, task P10.SS1.SH1.T165), in the first registered spacedock's `.fleet/ops.toml`, holds:
  - `[director.caps]`: agents at once **per Ship Class** across all machines (example: `claude-code = 15`, `antigravity = 5`);
  - `[[director.machines]]`: the spawn order, and per machine `min_cloud`, `min_local`, `max_cloud`, `max_local`, `min_free_gb` and `degraded`.
- Not in the charter, though the rule pack sets them:
  - caps **per model** (section 8: Fable 3, Opus 5, Sonnet 7, Haiku 9, at most 10 Claude Code; Carbon 1, Neon 3, Hydrogen 5, at most 5 Antigravity);
  - **timed overrides** (section 8: "unless I specifically override the limit ... under specific situations");
  - the ROG's local agent "only if authorized", and "the machine he is actively using as his primary desktop defers to the ROG" (section 7).
- The values are edited by hand in the TOML file. FleetView shows none of them.
- `src/toml.ts` reads TOML; nothing writes it back.

### Agent templates

- 15 built-in templates in `agents/templates/*.toml`, embedded into fleetctl (`src/agent-templates-embedded.ts`). A repo may add or override one in `<repo>/.fleet/agents/<slug>.toml`.
- `fleetctl agent template list|show|check` (P23.SS1.SH1.T1); dispatch takes `--agent` and the Task's `agent` field (P23.SS1.SH1.T5); Fighters take Lieutenant templates (P23.SS1.SH1.T6).
- The six fields: rank and role, class and model, effort, skills, tools (`allow`, `mcp`, `read_only`), machines, done. MCP servers must be in `KNOWN_MCP_SERVERS` (`src/agent-templates.ts`).
- FleetView shows no templates. Changing one means editing a TOML file.
- Nothing groups skills, tools and MCP servers into a preset.

## 4. Words

New words (to go into `GLOSSARY.md` when the first ticket lands):

- **Service**: a long-running program the fleet relies on (OmniRoute, the live store, a Docker service, the plan home, the watcher). It has a probe, a keeper and a host.
- **Host**: the one machine a one-host service runs on. A per-machine service (the watcher) has no host; it runs on each machine.
- **Movable**: a service whose host may be changed from FleetView. A service a rule ties to one machine is **locked**, and the lock names the rule (ADR 0012, rule pack section 7).
- **Fleet cap**: the most agents at once of one Ship Class or one model, all machines together.
- **Machine limit**: one machine's minimum and maximum cloud and local agents, its free-memory floor, whether it may run local agents, and whether it is degraded.
- **Override**: a cap or limit changed for a stated time, with a reason; it ends by itself and the normal value applies again.
- **Kit**: a named preset of skills, tools and MCP servers for one craft (for example "Test-first": the tdd skill and `Bash(bun test:*)`). A template may list kits; they are expanded into its fields when it is loaded.
- **Agent builder**: the FleetView form, and the `fleetctl agent template new` command behind it, that makes a new template from a starting template and kits.

## 5. How each feature works

### Feature 1: which machine hosts which service (mock-up 2)

![services](mockups/2-services.svg)

- One fleet-wide services list replaces the Mac-only file: `<fleet home>/services.json`, the same shape as `mac-services.json` plus, per service, `host` (a Sector name, or `every` for the watcher), `may_run_on` (Sector names) and `locked` (the rule that ties it, if any). `mac-services.json` is read as the Mac's list until it is migrated (ADR 0010: the new tool takes over the old tool's data).
- `fleetctl services list [--json]` shows every service, its host, whether it answers (from each host's last watcher check) and its keeper. Each machine's watcher checks only the services it hosts.
- The plan home is one row of that table. Its host is the existing `plan_home_sector` setting; there is no second copy.
- The owner's D2: a host picker and Move for OmniRoute, the plan home and the First Mate. `fleetctl services move <name> --to <machine>` stops it on the old host, starts it on the new one, waits for its probe, points every machine at it, and moves it back if the new host never answers. The live store, the Docker services and oMLX are locked to the Mac and show the rule that ties them; a move of a locked service is always refused.

### Feature 2: agent limits per machine (mock-up 3)

![limits](mockups/3-limits.svg)

- Each machine's page, Settings tab, "Agents on this machine": its place in the spawn order, cloud and local minimum and maximum, free-memory floor, local agents allowed, degraded with a reason, and what runs there now.
- Agents > Limits: the fleet caps per class and per model, the active overrides with their end time, and "your main computer" (whose agents go to the ROG, rule pack section 7).
- The record stays the charter's `[director]` table. New keys: `[director.model_caps]` (for example `"claude-code.opus" = 5`), `local_allowed` per machine, `primary` (the owner's main computer) and `[[director.overrides]]` (`target`, `value`, `until`, `why`). The Director keeps every one of them.
- FleetView never edits the file itself. `fleetctl director set ...` and `fleetctl director override ...` write the table in place, keeping its comments and order, and refuse a value the charter check would refuse.
- The owner's D3: per machine, cloud and local agents (at least, at most), the free-memory floor, local allowed and degraded. No per-provider counts per machine; caps per model stay fleet-wide.

### Feature 3: agent settings (mock-up 4)

![templates](mockups/4-templates.svg)

- Agents > Templates lists every template the selected project sees: built-in, overridden or the project's own, with rank, class and model.
- Opening one shows all six fields as controls, the check result (skills found, model fits the class, effort allowed) and what the template sends on each turn (count of skills, tools and MCP servers).
- Saving runs `fleetctl agent template set <slug> ...`, which runs the template check first and refuses a template that fails it.
- The owner's D4 (ADR 0013): each save picks its scope. "This project" writes `<repo>/.fleet/agents/<slug>.toml` at once. "Every project" writes no file; it adds a Task to FleetCommand's plan holding the new template and the reason, so the built-in library is changed, reviewed and shipped with the next upgrade.

### Feature 4: the agent builder (mock-up 5)

![builder](mockups/5-builder.svg)

- "New agent" on Agents > Templates. Pick a template to start from, or blank. Then the name, rank, role, class, model and effort. Add kits, then single skills, tools or MCP servers. Then machines and what done means.
- The agent it makes is shown as it is built, checked live: every skill is found on every machine, the model fits the class, every MCP server is known, and a read-only agent has no write tool.
- Saving makes a template (the same file as feature 3, with the scope of ADR 0013), and "Use on a Task..." sets a Task's `agent` field so the Director starts it like any other.
- The same is possible without FleetView: `fleetctl agent template new <slug> --from <slug> --kit <kit> ...`.
- Starter kits, kept in `agents/kits/<slug>.toml` and embedded like the templates: Test-first, Front end, Database, Read-only review, Docker, Research, Writing, Godot. The first eight templates' skills are rewritten as kits where that does not change what they load.
- The owner's D5: "ALl the above.  Make options that allow users to cre3ate agents using various methods in a flexible way." So the builder offers every way, all filling one draft so a user can switch way without losing choices:
  - **one page** (mock-up 5): choices on the left, the agent and its checks on the right (ticket 13);
  - **step by step**: Start from, Role and model, Kits and tools, Machines and done, Review and save (ticket 15);
  - **describe the job**: a sentence, drafted into a template by `fleetctl agent template draft` (one call to Haiku at low effort, no tools), checked and then adjusted in either view; it never saves by itself (tickets 14 and 15);
  - **copy an existing template** (Start from) and the command line (`fleetctl agent template new`).

## 6. Checks

- `bun run check` runs the template, kit and charter checks, as it does today for templates.
- `fleetctl services list` refuses a services file where a locked service names a host outside `may_run_on`, or two services claim the same one-host role.
- The charter check refuses a model cap above its class cap, an override with no end time or no reason, and an override whose end has passed (it is removed by the Director and logged).
- Every FleetView page here is proved by a `herdr-app shot` on the Mac and the PC, as the other pages are.

## 7. Decisions

Elected (obvious; recorded here, not asked):

| Id | Question | Choice | Why |
|---|---|---|---|
| E1 | Where FleetView's changes go | Always through fleetctl into the file that is the record (charter, services list, template files); FleetView never writes those files itself | The Director and the First Mate must use the values the page shows; ADR 0010 |
| E2 | Per-model caps and timed overrides | Added to the charter with the rule pack's numbers as the example | Rule pack section 8 sets both; the charter lacks them |
| E3 | ROG local agents and "main computer defers to the ROG" | Charter keys `local_allowed` and `primary`, kept by the Director | Rule pack section 7 |
| E4 | Kits | A new kind of file beside the templates; a template may list kits | The owner's "preconfigured tools or skilols" |
| E5 | The watcher | Per machine, never movable; one row "every machine" | Every machine must run its own |
| E6 | The plan home | One row of the services table, using the existing `plan_home_sector` setting | One record per value |

Asked on the Decisions page; the owner answered all five on 19 Dec 2026 (21:31 to 21:35 UTC). His answers, quoted exactly:

- **D1, placement** (P10.SS1.SH1.T170.D1, mock-up 1). Recommended: the four places as drawn.
  Answer: "Four places: Machines > Services; each machine's Settings tab for its own agent limits; Agents > Limits for fleet caps; Agents > Templates with a New agent button for the builder"
- **D2, moving services** (P10.SS1.SH1.T170.D2, mock-up 2). Recommended: a host picker and Move for movable services; the live store, Docker services and oMLX locked to the Mac with the rule shown.
  Answer: "A host picker and a Move button for services that can move (OmniRoute, plan home, First Mate); live store, Docker services and oMLX shown locked to the Mac with the rule that ties them"
- **D3, per-machine numbers** (P10.SS1.SH1.T170.D3, mock-up 3). Recommended: cloud and local per machine, with the per-model caps fleet-wide.
  Answer: "Per machine: cloud and local agents (at least, at most), free-memory floor, local allowed, degraded; caps per model stay fleet-wide"
- **D4, where a template change is kept** (P10.SS1.SH1.T170.D4, mock-up 4; ADR 0013). Recommended: "this project" writes the project's own copy; "every project" opens a Task that changes FleetCommand's built-in library, reviewed and shipped with the next upgrade.
  Answer: "You pick per save: 'this project' writes the project's own copy in its repo now; 'every project' opens a Task that changes FleetCommand's built-in library, reviewed and shipped with the next upgrade"
- **D5, how the builder looks** (P10.SS1.SH1.T170.D5, mock-up 5). Recommended: one page with kits and a live preview. He wrote his own answer instead of picking one.
  Answer: "ALl the above.  Make options that allow users to cre3ate agents using various methods in a flexible way."

## 8. Tickets

In the plan as epic **P27**, "Settings and agents: services per machine, agent limits, agent settings and an agent builder": four features (P27.SS1 to P27.SS4), each with one sprint, 15 Tasks. Ticket files are in `.scratch/settings-agents/issues/`, each with its try-it steps. They are generated from `tickets.json` by `bun .scratch/settings-agents/make-tickets.ts --root <repo>` (rerunnable; made ids are kept in `plan-ids.json`; `--sync` updates titles, descriptions and statuses). The owner's answers go into `answered.json`; a rerun with `--sync` then sets every Task whose decisions are all answered to todo.

Every decision is answered, so all 15 Tasks are todo; the Director starts each once its `after` is done. The Decisions column names the answers each Task builds on.

| # | Plan Task | Ticket | After | Decisions | Agent template |
|---|---|---|---|---|---|
| 01 | P27.SS1.SH1.T1 | Services: one fleet-wide services list with a host per service, and fleetctl services list | none | none | back-end (claude-code, sonnet) |
| 02 | P27.SS1.SH1.T2 | Services: fleetctl services move <name> --to <machine>, with rollback | 01 | D2 | back-end (claude-code, opus) |
| 03 | P27.SS1.SH1.T3 | FleetView: Machines > Services and a Services tab on each machine | 01 | D1, D2 | front-end (claude-code, sonnet) |
| 04 | P27.SS2.SH1.T1 | Agent limits: per-model caps, local_allowed and the main computer in the charter, kept by the Director | none | none | back-end (claude-code, opus) |
| 05 | P27.SS2.SH1.T2 | Agent limits: timed overrides of a cap or a machine limit, which end by themselves | 04 | none | back-end (claude-code, sonnet) |
| 06 | P27.SS2.SH1.T3 | Agent limits: fleetctl director set writes the [director] table in place | 04 | none | back-end (claude-code, sonnet) |
| 07 | P27.SS2.SH1.T4 | FleetView: each machine's agent limits on its Settings tab, and Agents > Limits | 05, 06 | D1, D3 | front-end (claude-code, sonnet) |
| 08 | P27.SS3.SH1.T1 | Agent settings: fleetctl agent template show --json with its source, check result and per-turn load | none | none | back-end (claude-code, sonnet) |
| 09 | P27.SS3.SH1.T2 | Agent settings: fleetctl agent template set, kept where decision D4 says | 08 | D4 | back-end (claude-code, sonnet) |
| 10 | P27.SS3.SH1.T3 | FleetView: Agents > Templates, every template's settings | 09 | D1, D4 | front-end (claude-code, sonnet) |
| 11 | P27.SS4.SH1.T1 | Agent builder: kits of skills, tools and MCP servers, and fleetctl agent kit list\|show\|check | none | none | back-end (claude-code, sonnet) |
| 12 | P27.SS4.SH1.T2 | Agent builder: fleetctl agent template new from a template and kits | 11, 09 | D4 | back-end (claude-code, sonnet) |
| 13 | P27.SS4.SH1.T3 | FleetView: the New agent builder, on one page | 12, 10 | D1, D5 | front-end (claude-code, opus) |
| 14 | P27.SS4.SH1.T4 | Agent builder: fleetctl agent template draft, a template drafted from a sentence | 12 | D5 | back-end (claude-code, opus) |
| 15 | P27.SS4.SH1.T5 | FleetView: the builder's step-by-step and describe-the-job ways | 13, 14 | D5 | front-end (claude-code, sonnet) |

## 9. Found while planning (for the First Mate, not built here)

- The charter example (`examples/ops.toml`) caps `claude-code` at 15; rule pack section 8 says at most 10 Claude Code agents. FleetCommand's own `.fleet/ops.toml` on the PC has no `[director]` table; the live caps come from the first registered spacedock that has one, which was not read here. Ticket 04 adds the per-model caps; the First Mate should check the live total against the rule pack.
- ADR 0012 (the live store) is on branch `fleet/cmd/P10.SS1.SH1.T166`, not yet on main; ticket 01 names it as the live store's lock.
