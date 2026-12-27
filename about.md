---
layout: home
title: About FleetCommand
description: What FleetCommand is, what it does, where it runs and which version this site describes.
---

# About FleetCommand

FleetCommand runs a fleet of coding agents across your own machines and maps the work to a Starfleet command hierarchy. You command as **Fleet Admiral**. You talk to one supervisor, the **First Mate**; it plans the work, starts agents, answers their questions and brings finished work back to you. Each agent works in its own isolated copy of your repository, on its own branch, and nothing reaches `main` until it is checked and accepted.

This site describes FleetCommand **0.10.3**.

## What it does

- **Plans the work in ranks.** The build plan has five levels: Planet (epic), Space Station (feature), Ship (sprint), Task and Target. Every level has its own rank, its own scope and its own git boundary, so planning stays separate from doing.
- **Gives every agent a Berth.** A Commander works one Task in its own copy of the repository at `.fleet/spacedock/cmd-<task>/`, on the branch `fleet/cmd/<task>`.
- **Keeps you in charge of `main`.** Agents report, ask and finish; only you, or the First Mate on your behalf, accept work and merge it.
- **Shows the whole fleet in one window.** FleetView holds the Dashboard, Tasks, Decisions, Spend, the Ship's Log and the map of your machines.
- **Runs across machines.** Each machine is a **Sector** with its own fleet, and one Sector can command another over ssh.
- **Works with the agents you already use.** Claude Code and Codex are supported harnesses, among others.

## Where it runs

| Item | Mac | PC |
| --- | --- | --- |
| System | macOS (Apple silicon or Intel) | Windows (x64 or ARM) |
| Program | `fleetctl` | `fleetctl.exe` |
| Window | FleetView in Herdr | FleetView in Herdr |
| Install | [Installation: On a Mac](docs/manuals/installation/README.md) | [Installation: On Windows (PC)](docs/manuals/installation/README.md) |

Linux is smoke-tested. Both platforms use the same commands, the same fleet home layout and the same manuals; where a step differs, the manuals give it twice, once **On a Mac** and once **On Windows (PC)**, and the [searchable manuals site](docs/manuals/site/index.html) can hide the one you do not need.

## The words

FleetCommand uses Starfleet names for its parts. Each has a plain word beside it, and every one is defined in the [Glossary](docs/glossary.md).

| Rank | Plain word | Holds |
| --- | --- | --- |
| Fleet Admiral | the owner (you) | everything; accepts finished work |
| Orchestrator | the one top agent | the Fleet Admiral's goals and deliverables, and one line of status from each fleet's First Mate |
| Director | code, not a model | which machine has room, and the caps and spawn order of the charter's `[director]` table |
| First Mate | supervisor | one machine's fleet: dispatch, review, decisions |
| Admiral | epic orchestrator | one Planet (epic) |
| Commodore | feature orchestrator | its Space Station and its Ships by title and status, no Task detail |
| Captain | sprint orchestrator | one Ship (sprint) |
| Commander | agent | one Task, in its Berth |
| Fighter | sub agent | one Target (work item) |

## Licence and credits

FleetCommand is released under the MIT licence. It carries open-source parts, each recorded with its upstream and licence in the repository's `NOTICE` file: among them the LCARS layout this site's look comes from ([LCARS base](docs/lcars-base.md)) and the Antonio font, under the SIL Open Font Licence 1.1.

Made by [its creator](creator.md).
