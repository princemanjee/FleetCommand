# A template change is kept in the project's own copy now, or made fleet-wide through a reviewed Task

Status: accepted. Decided for plan Task P10.SS1.SH1.T170 on 2026-12-19. Spec: `.scratch/settings-agents/spec.md`. Numbered 0013 because ADR 0012 (the live store) was still on its own branch when this was written; it is on main now.

The owner asked that day for "a config page for agents" and "an agent builder so that someone can build an agent with preconfigured tools or skilols etc". He answered decision P10.SS1.SH1.T170.D4, quoted exactly:

- D4: "You pick per save: 'this project' writes the project's own copy in its repo now; 'every project' opens a Task that changes FleetCommand's built-in library, reviewed and shipped with the next upgrade"

## What was the choice

The 15 agent templates are built into fleetctl from `agents/templates/*.toml`, and a project may override one in `<repo>/.fleet/agents/<slug>.toml` (P23.SS1.SH1.T1). FleetView is to show every template and let the owner change it and build new ones. A saved change had to live somewhere. The alternatives were:

- per save, the project's own copy now, or a reviewed change to the built-in library;
- a fleet-wide library in the fleet home, synced to every machine and used at once;
- the project's copy only, with fleet-wide changes made in the FleetCommand repo by hand.

## Decision

1. Every save from the Templates page or the agent builder names its scope.
2. **This project**: `fleetctl agent template set|new --scope project` writes `<repo>/.fleet/agents/<slug>.toml` in that project's repo at once. The project's dispatches use it from the next start.
3. **Every project**: the same command with `--scope fleet` writes nothing in any repo. It adds a Task to FleetCommand's plan whose description holds the whole new template and the reason. A Commander makes the change in `agents/templates/`, the check and review run as for any Task, and every machine gets it with the next `fleetctl upgrade`.
4. There is no template library in the fleet home.

## What it rules out

- A template that changes on every machine without a review.
- Template files outside a git repository.
- FleetView writing template files itself; it runs fleetctl, which runs the template check first.

## Consequences

- A fleet-wide change is slow: it waits for a Commander, a review and an upgrade. A project that needs it sooner saves it for that project too.
- A project's copy is a full copy of the template, so a later change to the built-in one does not reach that project until its copy is removed. `fleetctl agent template show` says which copy is used.
