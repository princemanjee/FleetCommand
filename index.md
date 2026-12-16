---
title: FleetCommand
description: A fleet of coding agents across your own machines, mapped to a Starfleet command hierarchy. The FleetCommand docs, manuals and records.
class: home blueprint
---

<!-- The home page keeps the design of the original README (docs/readme.html): a hero with one
     emphasis figure, an asymmetric rank table, strip-of-three panels, blueprint diagrams, a
     full-width band and a sources list. Every fact is the software as it is now (P8.SS1.SH1.T75).
     Markdown pages here hold no Liquid; links to pages are Markdown links so GitHub Pages turns
     each .md into its .html. -->

<header class="hero-split" markdown="1">
<div class="hero-left" markdown="1">

# FleetCommand Maps Software Delivery to a Starfleet Command Hierarchy

<p class="deck">You command as <strong>Fleet Admiral</strong>. You talk to one supervisor, the <strong>First Mate</strong>, and it plans the work, starts agents, answers their questions and brings finished work back to you. <strong>Admirals</strong> hold <strong>Planets</strong> (epics), <strong>Captains</strong> hold <strong>Ships</strong> (sprints), <strong>Commanders</strong> work <strong>Tasks</strong> and <strong>Fighters</strong> take <strong>Targets</strong> (work items), each in its own isolated copy of your repository, on a Mac and a PC, inside the project folders you already have.</p>

This site describes FleetCommand **0.10.2**, for **macOS, Windows and Linux**. New here? Start with the [Quick Start](docs/manuals/quick-start/README.md), or read [what FleetCommand is](about.md).

<p class="docs-cta"><a class="docs-cta-link" href="docs/">Open the Docs Library</a> every manual, guide, decision and record, at <code>/docs/</code>.</p>

</div>
<div class="hero-right">
<div class="emphasis-numeral">5 min</div>
<div class="emphasis-caption">The longest an agent's committed work can sit unpushed. Every report pushes the agent's branch to origin, and the watcher pushes any branch that differs every five minutes. Work is never lost.</div>
</div>
</header>

<section class="sec-s" markdown="1">
<div class="grid-12" markdown="1">
<div class="asym-left" markdown="1">

## The Chain of Command and the Five Plan Levels

Scattered agents waste tokens because nothing separates planning from doing. FleetCommand gives every level of delivery its own rank, its own scope and its own git boundary. The plan has five levels: **Planet** (epic), **Space Station** (feature), **Ship** (sprint), **Task** and **Target**. Each rank reports one link up (`fleetctl chain`), and every word is defined in the [Glossary](docs/glossary.md).

</div>
<div class="asym-right" markdown="1">

| Rank (screen name) | Plain word | Holds | Works in |
| --- | --- | --- | --- |
| **Fleet Admiral** | the owner (you) | everything; accepts finished work | FleetView and the First Mate's chat |
| **Orchestrator** | top orchestrator | every fleet, through each fleet's First Mate | its own terminal |
| **First Mate** | supervisor | one machine's fleet: dispatch, review, decisions | `.fleet/home/first-mate` |
| **Admiral** | epic orchestrator | one **Planet** (epic) and its **Space Stations** (features) | the Planet's brief only |
| **Captain** | sprint orchestrator | one **Ship** (sprint); every Ship has one | `fleet/ship/sprint-<id>` |
| **Commander** | agent | one **Task** | its **Berth**: `.fleet/spacedock/cmd-<task>/` |
| **Fighter** | sub agent | one **Target** (work item) | its Commander's Berth |

</div>
</div>

<figure>
<div class="fig-title">From the Fleet Admiral to Fighters on Targets: seven ranks, each one link from the next</div>
<img src="assets/img/chain-of-command.svg" alt="The chain of command: Fleet Admiral, Orchestrator, First Mate, Admiral (Planet), Captain (Ship), Commander (Task, in its Berth), Fighter (Target)">
<figcaption>Cyan ranks command; amber ranks hold the plan's levels. A rank works only on what its level holds.</figcaption>
</figure>

<figure>
<div class="fig-title">The Agent map draws every agent as a ship, placed by what it is doing</div>
<img src="docs/manuals/user/img/mac-agent-map.png" alt="The FleetView Agent map on a Mac: each agent drawn as a ship">
<figcaption>FleetView's Agent map on a Mac. Every screen is described in the <a href="docs/manuals/user/">User Manual</a>.</figcaption>
</figure>

</section>

<section class="sec-s" markdown="1">

## One Window, One Supervisor per Machine, on a Mac and a PC

Each machine is a **Sector** and runs its own fleet with its own First Mate. One command-line program, `fleetctl`, works the same in macOS `zsh` and Windows PowerShell, and one Sector commands the other over ssh (`fleetctl --fleet <machine> <command>`). Linux is smoke-tested.

<div class="strip-3">
<div class="strip-item">
<h3>1. The First Mate decides, and asks once</h3>
<p>The First Mate dispatches work, reviews it and answers routine choices itself, then tells you what it decided. It asks you only about something destructive, irreversible, security-sensitive, a credential or spending money, and it asks once. Your standing orders live in the charter's <code>[owner_orders]</code>.</p>
</div>
<div class="strip-item">
<h3>2. One <code>fleetctl</code> on both systems</h3>
<p>The same commands, the same fleet home layout and the same manuals on macOS (<code>fleetctl</code>) and Windows (<code>fleetctl.exe</code>). <code>fleetctl wait --sector all</code> waits on both machines, and <code>fleetctl sync</code> keeps them in line.</p>
</div>
<div class="strip-item">
<h3>3. FleetView, with an LCARS frame</h3>
<p>FleetView is a mod for the Herdr desktop app, and every page reads its data from <code>fleetctl</code>: Dashboard, Tasks, Plan, Board, Decisions, Spend, the Ship's Log, the Agent map and the map of your machines. The optional <code>fleet-view-lcars</code> layout gives it the frame this site wears.</p>
</div>
</div>

<figure>
<div class="fig-title">Two Sectors, two First Mates, one Fleet Admiral</div>
<img src="assets/img/fleet-architecture.svg" alt="Tier 1: Fleet Admiral, Orchestrator and FleetView. Tier 2: a Mac Sector and a PC Sector, each with a First Mate, joined over ssh. Tier 3: Admirals, Captains and Commanders in Berths. Tier 4: the ledger, git and origin, StarFleet Command and Memory Alpha.">
<figcaption>The Orchestrator commands each fleet through its First Mate. State lives in each repository's <code>.fleet/ledger/</code> and in git; models route through StarFleet Command (OmniRoute) and memory through Memory Alpha (MemPalace).</figcaption>
</figure>

<figure>
<div class="fig-title">The Dashboard on a Mac</div>
<img src="docs/manuals/user/img/mac-dashboard.png" alt="The FleetView Dashboard on a Mac">
<figcaption>The Dashboard: agents, what waits on you, spend and the Activity chart. The PC shots below use the LCARS frame.</figcaption>
</figure>

</section>

<section class="sec-s" markdown="1">
<div class="grid-12" markdown="1">
<div class="asym-left" markdown="1">

## The Spacedock Lives Inside Your Repository

`fleetctl commission .` turns an existing repository into a **Spacedock**. It adds one `.fleet/` folder, excluded from git, and never clones your repository anywhere else.

</div>
<div class="asym-right" markdown="1">

Each Commander works in its **Berth**, a git worktree at `.fleet/spacedock/cmd-<task>/` on the branch `fleet/cmd/<task>`, sharing the repository's objects. Fighters work inside their Commander's Berth. Your main checkout changes only when checked, accepted work merges.

| Path | What it holds |
| --- | --- |
| `<repo>/` | Your main checkout. It changes only when checked, accepted work merges. |
| `.fleet/ops.toml` | The charter: merge policy, default agent program, check command, model routes, the owner's standing orders |
| `.fleet/ledger/` | The event ledger, the plan, agents' inboxes, bugs |
| `.fleet/ships/sprint-<id>.toml` | Each Ship's bridge log |
| `.fleet/spacedock/cmd-<task>/` | Berths: git worktrees sharing the repository's objects |

</div>
</div>

<figure>
<div class="fig-title">Berths inside <code>.fleet/spacedock/</code>, and one way to main</div>
<img src="assets/img/spacedock.svg" alt="The repository folder holds .fleet with ops.toml, ledger, ships and spacedock; three Berths each on its own fleet/cmd branch; accepted work goes through the merge guard to main">
<figcaption>No copies of copies: every Berth is a linked worktree of the one repository you already have.</figcaption>
</figure>

</section>

<div class="full-bleed-band" markdown="1">
<div class="grid-12" markdown="1">
<div class="asym-left" markdown="1">

## Nothing Reaches Main Unchecked, and Nothing Is Lost

Agents never accept their own work. Only you, or the First Mate on your behalf, accept it, and the merge guard and the local check stand between a branch and `main`.

</div>
<div class="asym-right">
<div class="strip-3">
<div class="strip-item">
<h3>Never lose work</h3>
<p>Agents commit at each step. Every <code>fleetctl report</code> pushes the agent's branch to origin, and the watcher pushes any branch that differs every 5 minutes. <code>fleetctl recover</code> and <code>fleetctl doctor --fix</code> bring a fleet back after a restart.</p>
</div>
<div class="strip-item">
<h3>The merge guard</h3>
<p>Before any merge, the merge guard runs the repository's check on the merged tree, and refuses a branch that quietly changes the checking rules (<code>biome.json</code>, <code>tsconfig.json</code>, <code>package.json</code> scripts). Then the charter's merge policy applies.</p>
</div>
<div class="strip-item">
<h3>Checked on your machines</h3>
<p><code>bun run check</code> runs lint, the format check, the type check, every test and <code>fleetctl --version</code>. It runs on your own machines, never on GitHub; <code>bun run verify:sectors</code> runs it on both.</p>
</div>
</div>
</div>
</div>
</div>

<section class="sec-s" markdown="1">

## How a Task Flows

<figure>
<div class="fig-title">From your goal to a merge, with one question at most</div>
<img src="assets/img/task-flow.svg" alt="The Fleet Admiral gives the First Mate a goal; the First Mate dispatches a Commander; the Commander commits and pushes with every report; a decision that is yours is asked once; on done the First Mate reviews and accepts, and the merge guard runs the check before the merge">
<figcaption>Every report pushes the branch; the First Mate asks you only what is yours to decide; the merge guard has the last word before <code>main</code>.</figcaption>
</figure>

<blockquote class="pull-quote">"Admirals hold the Planets, Captains steer the Ships, Commanders work their Tasks in their own Berths, and nothing reaches main until it is checked and accepted."</blockquote>

</section>

<section class="sec-s" markdown="1">

## Assimilations, Bugs, Decisions and Dollars Wasted

<div class="strip-3">
<div class="strip-item">
<h3>Assimilations</h3>
<p>Name one or more programs, each a <strong>Species</strong> at a path on a Sector, say what to understand and, if you want, what your project should end up doing. Each Species gets a <strong>Scan</strong> that studies it with the REA tools and writes findings; you answer rounds of questions (<strong>grilling</strong>), a spec and tickets are written, and nothing is built until you press <strong>Build</strong>. On the Agent map an Assimilation is a Borg cube and each Species a Borg sphere.</p>
</div>
<div class="strip-item">
<h3>Bugs and Decisions</h3>
<p>A bug you report (<code>fleetctl bug add</code>, or the Bugs view) becomes, at once, a fix Task in the project's standing Bugs Ship, and closes when that Task is done. Decisions lists what waits on you, by repository: pick an option or write your own words (<code>fleetctl answer</code>).</p>
</div>
<div class="strip-item">
<h3>Dollars wasted</h3>
<p>The Dashboard's Dollars wasted tile sums every <code>Est. cost</code> line in the owner's failure log (<code>fleetctl waste</code>), beside the Activity chart. Click a project to see it alone.</p>
</div>
</div>

<div class="shots">
<figure><img src="docs/manuals/user/img/pc-assimilations.png" alt="The Assimilations list on a PC, with sample data"><figcaption><strong>Assimilations</strong> (sample data): each one's stage, Species and Scans.</figcaption></figure>
<figure><img src="docs/manuals/user/img/pc-map-borg.png" alt="The Agent map's REA area: Assimilations as Borg cubes, Species as Borg spheres"><figcaption><strong>The REA area</strong> of the Agent map: cubes and spheres.</figcaption></figure>
<figure><img src="docs/manuals/user/img/pc-bugs-list.png" alt="The Bugs view on a PC"><figcaption><strong>Bugs</strong>: each bug with its fix Task and that Task's live status.</figcaption></figure>
<figure><img src="docs/manuals/user/img/mac-decisions.png" alt="The Decisions page on a Mac"><figcaption><strong>Decisions</strong>: pick an option or write your own words.</figcaption></figure>
<figure><img src="docs/manuals/user/img/pc-dollars-wasted.png" alt="The Dollars wasted tile and the Activity chart on a PC"><figcaption><strong>Dollars wasted</strong> and the <strong>Activity</strong> chart.</figcaption></figure>
<figure><img src="docs/manuals/user/img/mac-topology.png" alt="Fleet topology on a Mac: each machine's fleet with its First Mate"><figcaption><strong>Topology</strong>: both fleets, each with its own First Mate.</figcaption></figure>
</div>

</section>

<section class="sec-s" markdown="1">

## What You Can Do Today

| Job | Command | Screen |
| --- | --- | --- |
| Plan and dispatch work | `fleetctl task add`, `fleetctl dispatch <task>` | Tasks, Plan, Board |
| Pick the agent program | `--class claude-code`, `codex`, `antigravity`, `opencode`, `perplexity` | New task form |
| Run on a local model | `fleetctl dispatch <task> --local` (oMLX through OpenCode) | |
| Answer what waits on you | `fleetctl answer <id>` | Decisions |
| Steer a running agent | `fleetctl inbox send <task> "<text>"` | Chat, Mailbox |
| Review and merge | `fleetctl berth diff`, `task accept`, `ship merge` | Task panel |
| Learn from other programs | `fleetctl assimilation new ...` | Assimilations |
| Report a bug | `fleetctl bug add ...` | Bugs |
| See where things stand | `fleetctl status`, `fleetctl bearings` | Dashboard, Ship's Log |
| See what failures cost | `fleetctl waste` | Dashboard: Dollars wasted |
| Command the other machine | `fleetctl --fleet <machine> <command>` | Topology, Machines |
| Add a Mac or PC to the fleet | `fleetctl sector add <user@host>` | |
| Limit Commanders to their Berths | `fleetctl sandbox on`, `off` (off by default) | Settings |
| Recover after a restart | `fleetctl recover`, `fleetctl doctor --fix` | |

Install in one line. On a Mac, in Terminal: `curl -fsSL https://cv.princerehman.com/FleetCommand/install.sh | sh`. On a PC, in PowerShell: `irm https://cv.princerehman.com/FleetCommand/install.ps1 | iex` (or, where security software blocks that, `curl.exe -fsSLo install.cmd https://cv.princerehman.com/FleetCommand/install.cmd && install.cmd && del install.cmd` in Command Prompt). Each installs Herdr, `fleetctl`, FleetView and the agent programs, and ends with a checklist of what to sign in to. On Linux the same one-line installer runs (it clones and builds, since no Linux download is published yet). The [Installation Guide](docs/manuals/installation/README.md) gives every step for both, and the [Operator Guide](docs/operator-guide.md) is the full command reference.

</section>

<section class="sec-s libraries" markdown="1">

## The Doc Libraries

The doc libraries live apart from this site, in their own section with their own index page. <a class="docs-cta-link" href="docs/">Open the Docs Library</a>

### Manuals

- [Search the manuals](docs/manuals/site/index.html)
  Every manual in one searchable site, with a Mac / PC filter and an index of terms.
- [Quick Start](docs/manuals/quick-start/README.md)
  Install, commission a repository and dispatch your first agent.
- [Installation](docs/manuals/installation/README.md)
  Every install step, on a Mac and on a PC.
- [User Manual](docs/manuals/user/README.md)
  Every screen in FleetView and what it does.
- [How-to](docs/manuals/how-to/README.md)
  Short recipes for everyday jobs.
- [Instructions](docs/manuals/instructions/README.md)
  Step-by-step walk-throughs.
- [Technical Manual](docs/manuals/technical/README.md)
  How the parts behind the screens work.
- [Development Manual](docs/manuals/development/README.md)
  Building and changing FleetCommand itself.
- [FAQ](docs/manuals/faq/README.md)
  Answers to the questions people ask first.
- [Support](docs/manuals/support/README.md)
  When something goes wrong, and how to recover.

### Operating and building

- [Operator Guide](docs/operator-guide.md)
  Install, commission, operate and recover a fleet.
- [Supervisor contract](docs/supervisor-contract.md)
  The rules the First Mate works by.
- [Verb map](docs/verb-map.md)
  Every engine command the screens call, with its fleetctl equivalent.
- [Development](docs/development.md)
  How to build, test and lay out code.
- [Agent docs](docs/agents/index.md)
  Issue tracker, triage labels and domain docs for agents.
- [Spikes](docs/spikes/index.md)
  What each experiment proved.

### Records

- [Decisions](docs/decisions.md)
  Every decision the Fleet Admiral made, with its date.
- [ADRs](docs/adr/index.md)
  Architecture decision records.
- [Glossary](docs/glossary.md)
  Every FleetCommand word, defined.

### About

- [About FleetCommand](about.md)
  What it is, what it does, where it runs and which version this site describes.
- [The creator](creator.md)
  Who made FleetCommand.
- [The original design](docs/readme.html)
  The blueprint this page grew from, as it was before the build.

</section>

<section class="sec-s" markdown="1">

## Sources and Open-Source Parts

<ol class="clean-list">
<li><a href="https://github.com/kunchenguid/firstmate">kunchenguid/firstmate</a>: the agent supervision design FleetCommand grew from.</li>
<li><a href="https://herdr.dev">Herdr</a> (<code>herdr-app</code>, <code>herdr-core</code>): the terminal runtime, window and mod system FleetView runs in.</li>
<li>OmniRoute: the model gateway, here called StarFleet Command, with per-Ship budget shields.</li>
<li>MemPalace: the local memory, here called Memory Alpha.</li>
<li>REA (Reverse Engineer Anything): the tools an Assimilation's Scans use.</li>
</ol>

Carried components and their licences are listed in the repository's `NOTICE` file. FleetCommand is MIT-licensed.

</section>
