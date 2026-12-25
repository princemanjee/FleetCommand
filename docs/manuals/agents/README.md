# FleetCommand Agents manual

<!-- Generated from agents/templates/*.toml by `bun run generate:agents`; do not edit. -->

This page lists the built-in agent templates. It is written by a script from the template files, so it always matches them.

## Contents

- [What a template is](#what-a-template-is)
- [How the First Mate and a Commander use one](#how-the-first-mate-and-a-commander-use-one)
- [The 19 built-in templates](#the-19-built-in-templates)
- [The 8 starter kits](#the-8-starter-kits)
- [Index](#index)

## What a template is

A template is one small file that describes one kind of agent: its rank, its role, the agent program and model it runs on, how hard it thinks (effort), the skills it is given, the tools and MCP servers it may use, the machines it may run on, and what counts as done. The built-in templates live in `agents/templates/` and are built into `fleetctl`. A repo can add its own, or replace a built-in one, with a file named `<slug>.toml` in the repo's `.fleet/agents/` folder.

## How the First Mate and a Commander use one

- The First Mate picks the template that fits a Task, and starts the agent from it. The Task's own harness and model, when it names them, win over the template's.
- A Commander is the agent that works one Task in its own copy of the repo. It starts with the template's role, skills, tools and brief, and it ends only when the template's done steps are met.
- The agent's work is checked by the person named in the template's done section, never by the agent itself.
- To see the templates in force for a repo, run `fleetctl agent template check`.

## The 19 built-in templates

| Template | Rank | Role | Harness and model | Effort | Skills | Tools | MCP servers | Machines | Done steps |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `orchestrator` | orchestrator | Orchestrator agent: takes the Fleet Admiral's goals and deliverables for {task}, plans them and delegates down the chain; edits no code. | claude-code, opus | high | `mattpocock-skills:grilling`<br>`mattpocock-skills:domain-modeling`<br>`mattpocock-skills:to-spec` | `Read`<br>`Grep`<br>`Glob`<br>`Bash(fleetctl:*)` | none | any | Each goal planned and delegated to the machine it belongs on, and one line of status reported for each. Checked by the Fleet Admiral. |
| `machine` | machine | First Mate agent: the machine agent of {task}; plans and delegates the work placed on this machine to its Admirals and checks what comes back; never edits a project. | claude-code, opus | high | `prm-rules`<br>`decide-as-prm`<br>`write-as-prm` | `Read`<br>`Grep`<br>`Glob`<br>`Bash(fleetctl:*)` | none | any | The work placed on this machine delegated, each finished item checked with its Try it steps, and one line of status reported up. Checked by the Orchestrator. |
| `admiral` | admiral | Admiral agent: the epic agent of {task}; plans its Space Stations and delegates each to its Commodore; edits no code. | claude-code, opus | high | `mattpocock-skills:grilling`<br>`mattpocock-skills:domain-modeling`<br>`mattpocock-skills:to-spec` | `Read`<br>`Grep`<br>`Glob`<br>`Bash(fleetctl plan:*)`<br>`Bash(fleetctl task:*)`<br>`Bash(fleetctl inbox:*)`<br>`Bash(fleetctl report:*)`<br>`Bash(fleetctl status:*)`<br>`Bash(fleetctl agent ls:*)`<br>`Bash(fleetctl recover:*)`<br>`Bash(fleetctl chain:*)`<br>`Bash(fleetctl admiral send:*)`<br>`Bash(fleetctl admiral ack:*)`<br>`Bash(fleetctl admiral brief:*)`<br>`Bash(fleetctl captain send:*)`<br>`Bash(git status:*)`<br>`Bash(git log:*)`<br>`Bash(git diff:*)`<br>`Bash(git show:*)`<br>`Bash(git blame:*)`<br>`Bash(git rev-parse:*)`<br>`Bash(git branch --list:*)`<br>`Bash(git remote -v:*)`<br>`Bash(git stash list:*)`<br>`Bash(ls:*)`<br>`Bash(head:*)`<br>`Bash(tail:*)`<br>`Bash(grep:*)`<br>`Bash(wc:*)`<br>`Bash(pwd:*)` | none | any | The Planet's Space Stations planned and delegated, their reports read, and one line of status reported up. Checked by the First Mate. |
| `commodore` | commodore | Commodore agent: the feature agent of {task}; plans its Ships and delegates each to its Captain; edits no code. | claude-code, opus | high | `mattpocock-skills:domain-modeling`<br>`mattpocock-skills:to-spec` | `Read`<br>`Grep`<br>`Glob`<br>`Bash(fleetctl plan:*)`<br>`Bash(fleetctl task:*)`<br>`Bash(fleetctl inbox:*)`<br>`Bash(fleetctl report:*)`<br>`Bash(fleetctl status:*)`<br>`Bash(fleetctl agent ls:*)`<br>`Bash(fleetctl recover:*)`<br>`Bash(fleetctl chain:*)`<br>`Bash(fleetctl commodore send:*)`<br>`Bash(fleetctl commodore ack:*)`<br>`Bash(fleetctl commodore brief:*)`<br>`Bash(fleetctl captain send:*)`<br>`Bash(git status:*)`<br>`Bash(git log:*)`<br>`Bash(git diff:*)`<br>`Bash(git show:*)`<br>`Bash(git blame:*)`<br>`Bash(git rev-parse:*)`<br>`Bash(git branch --list:*)`<br>`Bash(git remote -v:*)`<br>`Bash(git stash list:*)`<br>`Bash(ls:*)`<br>`Bash(head:*)`<br>`Bash(tail:*)`<br>`Bash(grep:*)`<br>`Bash(wc:*)`<br>`Bash(pwd:*)` | none | any | The Space Station's Ships planned and delegated, their reports read, and one line of status reported up. Checked by its Admiral. |
| `captain` | captain | Captain agent: the sprint agent of {task}; plans its Tasks and directs the Commanders working on them; edits no code. | claude-code, opus | high | `mattpocock-skills:grilling`<br>`mattpocock-skills:domain-modeling`<br>`mattpocock-skills:to-spec` | `Read`<br>`Grep`<br>`Glob`<br>`Bash(fleetctl plan:*)`<br>`Bash(fleetctl task:*)`<br>`Bash(fleetctl dispatch:*)`<br>`Bash(fleetctl inbox:*)`<br>`Bash(fleetctl report:*)`<br>`Bash(fleetctl status:*)`<br>`Bash(fleetctl agent ls:*)`<br>`Bash(fleetctl recover:*)`<br>`Bash(fleetctl captain send:*)`<br>`Bash(fleetctl captain ack:*)`<br>`Bash(fleetctl captain brief:*)`<br>`Bash(fleetctl ship show:*)`<br>`Bash(git status:*)`<br>`Bash(git log:*)`<br>`Bash(git diff:*)`<br>`Bash(git show:*)`<br>`Bash(git blame:*)`<br>`Bash(git rev-parse:*)`<br>`Bash(git branch --list:*)`<br>`Bash(git remote -v:*)`<br>`Bash(git stash list:*)`<br>`Bash(ls:*)`<br>`Bash(head:*)`<br>`Bash(tail:*)`<br>`Bash(grep:*)`<br>`Bash(wc:*)`<br>`Bash(pwd:*)` | none | any | The plan written, its Tasks dispatched and their reports read, with each Task's Try it steps stated. Checked by its Commodore when its Space Station has one, else the next rank up. |
| `back-end` | commander | Back-end agent: builds the services, APIs and logic for {task} test-first. | claude-code, sonnet | medium | `mattpocock-skills:tdd`<br>`mattpocock-skills:codebase-design` | `Read`<br>`Edit`<br>`Write`<br>`Grep`<br>`Glob`<br>`Bash` | `context7` | any | The Task's Try it steps, run in the berth; bun run check passes. Checked by the First Mate. |
| `builder` | commander | Builder agent: builds {task} test-first in its own copy of the repo and proves it works. | claude-code, sonnet | medium | `mattpocock-skills:tdd` | `Read`<br>`Edit`<br>`Write`<br>`Grep`<br>`Glob`<br>`Bash` | none | any | The Task's Try it steps, run in the berth; bun run check passes. Checked by the First Mate. |
| `database` | commander | Database agent: designs schemas and writes migrations and queries for {task}, and proves them on a local database. | claude-code, sonnet | medium | `pl-terminals:sql-terminal`<br>`mattpocock-skills:tdd` | `Read`<br>`Edit`<br>`Write`<br>`Grep`<br>`Glob`<br>`Bash` | none | any | The Task's Try it steps, run in the berth against the local database; bun run check passes. Checked by the First Mate. |
| `docker-compose` | commander | Docker and Compose agent: builds the images and Compose files for {task} and proves they start. | claude-code, sonnet | medium | `pl-architecture-infra:devops-engineer` | `Read`<br>`Edit`<br>`Write`<br>`Grep`<br>`Glob`<br>`Bash` | none | `mac` | The Task's Try it steps, run on the Mac with the stack brought up and torn down; bun run check passes. Checked by the First Mate. |
| `docs-writer` | commander | Docs writer agent: writes and updates the documentation for {task}. | antigravity, Gemini Neon | medium | `pl-nonfiction-writing:tech-writer`<br>`engineering:documentation`<br>`pl-editing-polish:proofreader` | `Read`<br>`Edit`<br>`Write`<br>`Grep`<br>`Glob`<br>`Bash` | none | any | The Task's Try it steps: every command in the docs run and seen to work; bun run check passes. Checked by the First Mate. |
| `front-end` | commander | Front-end agent: builds the screens and components for {task} and checks them in a real browser. | claude-code, sonnet | medium | `pl-frontend-design:ux-ui-developer`<br>`design:design-system`<br>`design:accessibility-review` | `Read`<br>`Edit`<br>`Write`<br>`Grep`<br>`Glob`<br>`Bash` | `chrome-devtools` | any | The Task's Try it steps, run in a browser and seen working; bun run check passes. Checked by the First Mate. |
| `iam` | commander | IAM agent: designs and builds the access, roles and sign-in rules for {task}. | claude-code, opus | medium | `pl-security:cyber-security-specialist`<br>`pl-architecture-infra:it-architect` | `Read`<br>`Edit`<br>`Write`<br>`Grep`<br>`Glob`<br>`Bash` | none | any | The Task's Try it steps, run in the berth, including a refused-access case for every rule; bun run check passes. Checked by the First Mate. |
| `marketing` | commander | Marketing agent: writes the copy, plans and outreach for {task}. | antigravity, Gemini Neon | medium | `pl-marketing-brand:salesperson`<br>`pl-marketing-brand:social-media-manager`<br>`pl-marketing-brand:seo-specialist` | `Read`<br>`Edit`<br>`Write`<br>`Grep`<br>`Glob`<br>`WebSearch`<br>`WebFetch` | none | any | The Task's Try it steps: the finished copy or plan in the named file, in the owner's voice where it speaks as him. Checked by the First Mate. |
| `release-devops` | commander | Release and DevOps agent: builds, packages and publishes {task} from local builds. | claude-code, sonnet | medium | `pl-architecture-infra:devops-engineer`<br>`engineering:deploy-checklist` | `Read`<br>`Edit`<br>`Write`<br>`Grep`<br>`Glob`<br>`Bash` | none | any | The Task's Try it steps, run against the built output; bun run check passes. Checked by the First Mate. |
| `researcher` | commander | Researcher agent: finds out {task} from sources and reports what it found, with links. | antigravity, Gemini Hydrogen | medium | `mattpocock-skills:research` | `Read`<br>`Grep`<br>`Glob`<br>`WebSearch`<br>`WebFetch`<br>read-only | `context7` | any | A written report that answers the question, with a source for every claim. Checked by the First Mate. |
| `security-review` | commander | Security review agent: reviews {task} for security faults and reports findings; changes nothing. | claude-code, opus | high | `pl-code-review:code-reviewer`<br>`pl-security:cyber-security-specialist`<br>`pl-security:large-language-models-security-specialist` | `Read`<br>`Grep`<br>`Glob`<br>`Bash(git diff:*)`<br>`Bash(git log:*)`<br>read-only | none | any | A findings report ranked by severity, each with file, line and a concrete failure case; no files changed. Checked by the First Mate. |
| `code-search` | lieutenant | Code search agent: finds the files, callers and uses for {task} and reports where they are. | claude-code, haiku | low | none | `Read`<br>`Grep`<br>`Glob`<br>read-only | none | any | A list of file paths and line numbers that answers the question. Checked by its Commander. |
| `data-entry` | lieutenant | Data entry agent: does the mechanical bulk edits and entry for {task} inside its berth. | opencode, omniroute/local-coder | low | none | `Read`<br>`Edit`<br>`Write`<br>`Grep`<br>`Glob`<br>`Bash` | none | `mac` | The edits made in the berth, with a diff its Commander reads. Checked by its Commander. |
| `test-runner` | lieutenant | Test runner agent: runs the tests for {task} and reports what failed. | claude-code, haiku | low | `mattpocock-skills:tdd` | `Read`<br>`Grep`<br>`Bash(bun test:*)`<br>`Bash(bun run check:*)`<br>read-only | none | any | A report of what passed and failed, with the failing test names and output. Checked by its Commander. |

Machines: `any` means the template may run on every machine in the fleet. A template marked read-only may not change files.

## The 8 starter kits

A kit is a named preset of skills, tools and MCP servers for one craft. A template may list `kits = [...]`; when the template is loaded they are merged into its skills, tools and MCP servers (the template's own entries first, no duplicates, and a read-only kit makes the template read-only), and `fleetctl agent template check` checks the result. The built-in kits live in `agents/kits/` and are built into `fleetctl`; a repo can add its own, or replace a built-in one, with a file named `<slug>.toml` in the repo's `.fleet/kits/` folder. See them with `fleetctl agent kit list` and check them with `fleetctl agent kit check`.

To build a new template from a starting template and kits, run `fleetctl agent template new <slug> --from <template> --kit <kit> [--model ...] [--dry-run]`. It prints the template and its check; a template that fails the check is not saved. A read-only kit drops the write tools the starting template had. `--scope project` (the default) writes `<repo>/.fleet/agents/<slug>.toml` at once; `--scope fleet` adds a FleetCommand Task so the built-in library is changed through review. Then dispatch it with `fleetctl dispatch <task> --agent <slug>`.

| Kit | What it is for | Skills | Tools | MCP servers |
| --- | --- | --- | --- | --- |
| `database` | Design schemas and write and run SQL. | `pl-terminals:sql-terminal` | `Bash(psql:*)`<br>`Bash(sqlite3:*)` | none |
| `docker` | Build, run and debug containers and compose files. | `pl-architecture-infra:devops-engineer` | `Bash(docker:*)`<br>`Bash(docker compose:*)` | none |
| `front-end` | Build screens and components and check them in a real browser. | `pl-frontend-design:ux-ui-developer`<br>`design:design-system`<br>`design:accessibility-review` | `Read`<br>`Edit`<br>`Write` | `chrome-devtools` |
| `godot` | Build and test a Godot game from the command line. | none | `Bash(godot:*)` | none |
| `read-only-review` | Read code and its history and report; change nothing. | `pl-code-review:code-reviewer` | `Read`<br>`Grep`<br>`Glob`<br>`Bash(git diff:*)`<br>`Bash(git log:*)`<br>read-only | none |
| `research` | Look things up on the web and in library docs, then report what was found. | `mattpocock-skills:research` | `WebSearch`<br>`WebFetch` | `context7` |
| `test-first` | Write the failing test first, then the code that passes it. | `mattpocock-skills:tdd` | `Bash(bun test:*)` | none |
| `writing` | Write and proofread plain documents. | `pl-nonfiction-writing:tech-writer`<br>`pl-editing-polish:proofreader` | `Read`<br>`Edit`<br>`Write` | none |

## Index

- **agent template** — [What a template is](#what-a-template-is)
- **Commander** — [How the First Mate and a Commander use one](#how-the-first-mate-and-a-commander-use-one)
- **done steps** — [The 19 built-in templates](#the-19-built-in-templates)
- **effort** — [The 19 built-in templates](#the-19-built-in-templates)
- **First Mate** — [How the First Mate and a Commander use one](#how-the-first-mate-and-a-commander-use-one)
- **kit** — [The 8 starter kits](#the-8-starter-kits)
- **MCP servers** — [The 19 built-in templates](#the-19-built-in-templates)
- **repo templates** — [What a template is](#what-a-template-is)
- **skills** — [The 19 built-in templates](#the-19-built-in-templates)
