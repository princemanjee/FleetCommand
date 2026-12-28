# Decisions

This file records the thirty-five decisions (D1 to D35) the Fleet Admiral made for FleetCommand. Each entry gives the question, the choice made, the date answered (UTC), and, where the Fleet Admiral added words of his own, what he said, put in plain words and not quoted. Lines marked "Plan's reading" are not what he said: they come from section 6 of the build plan (for D19 to D23, from the review-fixes spec, `.scratch/review-fixes-d33728a/spec.md`; for D24, from the unsigned-macOS report, `.scratch/review-fixes-d33728a/13-unsigned-macos-report.md`; for D25, from task P9.SS2.SH3.T1; for D26, from task P9.SS2.SH3.T10; for D27, from the supervisor's rule in task P9.SS2.SH3.T11; for D29, from task P2.SS1.SH1.T57; for D30, from task P2.SS1.SH1.T65; for D31 to D34, from task P10.SS1.SH1.T214, `.scratch/orchestration-layers/spec.md`; for D35, from task P10.SS1.SH1.T231) and say how an answer was read or what it changed.

Where a decision was answered more than once, the newest answer is the one recorded here.

## D1. Language and runtime of fleetctl

- Choice: TypeScript on Bun.
- Answered: 2026-11-18.
- The Fleet Admiral's words: none recorded.
- Plan's reading: Recommended option. Node stays as a drop-in fallback, and a small Rust helper as the fallback for secrets only.

## D2. HyperView

- Choice: Fork into FleetCommand as a new fleet-view layout.
- Answered: 2026-11-18.
- The Fleet Admiral's words: none recorded.
- Plan's reading: Recommended option. The installed copy keeps changing, so the first fork task fixes a base version first.

## D3. Where Commander berths live

- Choice: Inside the repository at `.fleet/spacedock/cmd-<task>/` with an override for each spacedock.
- Answered: 2026-11-18.
- The Fleet Admiral's words: none recorded.
- Plan's reading: Recommended option. Wording only; the plan builds both the default and the override.

## D4. Rank names

- Choice: The Starfleet blueprint's (the owner is Fleet Admiral, with Vice Admiral, Captain, Commander and Fighter below the First Mate).
- Answered: 2026-11-18.
- The Fleet Admiral's words: none recorded.
- Plan's reading: Recommended option, used inside FleetCommand only. firstmate keeps its own words.
- Changed by D18 (2026-11-28, plan task P1.SS2.SH1.T7): the rank set is now Orchestrator, First Mate, Admiral, Captain, Commander and Fighter. The Vice Admiral is no longer a rank: an Admiral agent holds each Planet.

## D5. Which ranks stand as agents at first

- Choice: First Mate and Commanders as agents, Vice Admirals as watcher rules, a Captain for a Ship as a switch in the charter, Fighters only when a Commander asks.
- Answered: 2026-11-18.
- What the Fleet Admiral said, in plain words: small Ships have Commanders, Fighters have Lieutenants, big Ships have Captains, and Ships report their status to the orchestrators.
- Plan's reading: Recommended option, with an instruction. The Captain switch became a size rule in the charter, and a small Ship has no Captain: one of its Commanders commands it and reports for it. Lieutenant is the rank of the agent that flies a Fighter; it is a name and a model route, not an extra agent. Each Ship's commanding officer reports its status to the First Mate. The instruction does not say where small ends and big begins; the plan makes it a charter setting starting at three Tasks, and that number is the plan's, not the Fleet Admiral's.
- Changed by D18 (2026-11-28, plan task P1.SS2.SH1.T7): a Vice Admiral was a watcher rule, not an agent; now each Planet has an Admiral agent, every Ship (small or big) has a Captain, and the Orchestrator and each fleet's First Mate stand above them. The Vice Admiral's watcher checks stay as checks the Admiral and First Mate read; they are not a rank.

## D6. Repository hosting

- Choice: A private GitHub repository.
- Answered: 2026-11-18.
- What the Fleet Admiral said, in plain words: the repository will be open source eventually, but for now it is a private GitHub repository.
- Fact since: the repository is public on GitHub (`princemanjee/FleetCommand`, `visibility: PUBLIC`, created 2026-11-19 UTC). GitHub gives its creation date, not the date it went public, and no reason or date for the change is recorded here or in the decision records. This entry stays as answered; the choice above no longer describes the repository.
- Plan's reading: Recommended option, with an instruction. Because what is committed now becomes public later, a licence, a notices file and a secrets check are needed from the first commit.

## D7. Licence for FleetCommand

- Choice: MIT.
- Answered: 2026-11-18.
- The Fleet Admiral's words: none recorded.
- Plan's reading: Recommended option. A notices file covers any carried Apache-2.0 and MIT code.

## D8. Relationship to firstmate

- Choice: Coexist and import, then move one repository at a time.
- Answered: 2026-11-18.
- The Fleet Admiral's words: none recorded.
- Plan's reading: Recommended option. firstmate keeps running until the phase 2 gate passes, the import is read-only and repeatable, and upstream firstmate is never modified.

## D9. Where OmniRoute runs

- Choice: One shared instance on the network.
- Answered: 2026-11-18.
- What the Fleet Admiral said, in plain words: OmniRoute is StarFleet Command.
- Plan's reading: Not the recommended option (the plan had recommended one instance in each Sector on loopback). OmniRoute's role is named StarFleet Command throughout. A shared instance needs its access checks turned on and a plan for when it is unreachable. D17 later allowed it to run in every Sector as well, so a shared instance is no longer the only arrangement.

## D10. MemPalace scope

- Choice: One global palace.
- Answered: 2026-11-18.
- What the Fleet Admiral said, in plain words: MemPalace is now called Memory Alpha, and the naming is to change to match a Google document he linked (the link is omitted here because it points to a private document).
- Plan's reading: Not the recommended option (the plan had recommended a palace in each spacedock). MemPalace's role is named Memory Alpha throughout, with the linked document's names for its parts. There is one archive and one hub, in the machine D17 designates, and `.fleet/palace/` holds only a pointer to it.

## D11. The look of the tactical bridge

- Choice: None of the listed options; the Fleet Admiral wrote his own.
- Answered: 2026-11-18.
- What the Fleet Admiral said, in plain words: the LCARS frame, and the colours from both, each as a setting or option.
- Plan's reading: The LCARS frame becomes a setting, and the Nightdrive and LCARS colours become a setting. The frame's origin and licence are not yet known, and a task settles that before anything is copied.

## D12. Linux

- Choice: After phase 5, with smoke tests through WSL.
- Answered: 2026-11-18.
- The Fleet Admiral's words: none recorded.
- Plan's reading: Recommended option. A Linux task is added after the phase 5 gate.

## D13. The command's name

- Choice: Keep fleetctl.
- Answered: 2026-11-18.
- The Fleet Admiral's words: none recorded.
- Plan's reading: Recommended option. The build also confirms that no other `fleetctl` is found first on the PATH.

## D14. What FleetCommand may change outside .fleet/

- Choice: Allow a mirror of the ledger, charter and Ship bridge logs in the fleet home, core.longpaths in each commissioned repository's local git config, and branches named `fleet/ship/...` and `fleet/cmd/...` in the repository.
- Answered: 2026-11-18.
- The Fleet Admiral's words: none recorded.
- Plan's reading: Recommended option (allow all three). Wording only in the plan's safeguards.

## D15. How Fighters run

- Choice: Child herdr-core terminals in their Commander's berth, with file reservations and git left to the Commander.
- Answered: 2026-11-18.
- The Fleet Admiral's words: none recorded.
- Plan's reading: Recommended option. The Fighters task no longer waits on this choice.

## D16. What happens when a Ship's shield is used up

- Choice: Refuse further requests and wake the First Mate.
- Answered: 2026-11-18.
- The Fleet Admiral's words: none recorded.
- Plan's reading: Recommended option. The task that was the degrade option becomes "hold the Ship and resume it".

## D17. Which Sector hosts StarFleet Command and Memory Alpha

- Choice: None of the listed options (the plan had recommended the Mac for both); the Fleet Admiral wrote his own.
- Answered: 2026-11-19.
- What the Fleet Admiral said, in plain words: StarFleet Command should be able to run on any machine or on all of them. Each machine is its own fleet, but, as with herdr, he can control other fleets from his local interface. MemPalace runs on the PC now but should work on whatever device he designates; it stays on the PC for now, with a migration tool in case he wants to move the system's components.
- Plan's reading: Each machine is its own fleet, commanding only the repositories on that machine; another fleet is commanded from here through its own `fleetctl` over herdr-core. StarFleet Command can run in any Sector, either each fleet's own or one shared. Memory Alpha is the existing archive on the Windows PC, adopted in place, with the hosting machine a setting. `fleetctl migrate` moves either service, and a fleet selector is added to the screens. The plan fixes no machine for StarFleet Command; the first route setup decides.

## D18. Chain of command and one orchestrator

- Choice: The Fleet Admiral's own design, replacing the rank set of D4 and D5 where they differ.
- Answered: 2026-11-23; restated in plan task P1.SS2.SH1.T7 on 2026-11-28.
- What the Fleet Admiral said (2026-11-23), in plain words: he wants one orchestrator at the top that he talks to, with an agent in each fleet that orchestrates that fleet; each Planet has an Admiral, each Ship has a Captain, and all work follows a chain of command. The Admiral holds the brief context of the epic, the Ship's Captain the context of the Task, and the worker agent or sub-agent the context of the single work item, to keep context windows and token use small and to cut hallucinations, drift and poor work. He wants one button on every screen that talks to the top orchestrator, which knows which screen he is on and has that context. Agents should talk to each other and keep chat logs and Ship logs, so he can see where things are and what decisions are made. Everything should surface without him asking for status updates, and when he does ask, the answer should not take 20 minutes or a million tokens, because it is already recorded and quick to recall.
- What the Fleet Admiral said in plan task P1.SS2.SH1.T7 (2026-11-28), in plain words: the same course, one top orchestrator, an agent in each fleet, an Admiral for each Planet, a Captain for each Ship and a chain of command, with each level holding only its own context. If there is a First Mate on both machines, he needs to see both. This changes decisions D4 and D5 (a Vice Admiral was a watcher rule, not an agent), and the new course is to be recorded in docs/decisions.md.
- Plan's reading: One top orchestrator is the Fleet Admiral's single point of contact; under it each fleet (machine) has its own First Mate; each Planet has an Admiral agent holding only the epic's brief; each Ship has a Captain holding only its Tasks; each worker holds only its one item. Orders go down and reports go up the chain, and every exchange, decision and Ship log is kept where the screens show it, so a status answer is read from the record rather than rebuilt. Plan tasks P1.SS2.SH1.T6 (the button with screen context), T7 (the chain of command) and T8 (surfaced logs and fast status).
- The new course (plan task P1.SS2.SH1.T7):
  - Ranks, top to bottom, each reporting one link up: Fleet Admiral (the owner) > Orchestrator (one) > First Mate (one in each fleet) > Admiral (one for each Planet) > Captain (one for each Ship) > Commander (one for each Task) > Fighter (one for a Target, when its Commander asks). A Space Station adds no rank; its Planet's Admiral holds it. The table is `src/chain.ts`, and `fleetctl chain [<item>]` prints it, or the chain above one item and the context its holder is given.
  - Each rank is given only its own scope: the Admiral the Planet's brief with its Space Stations and Ships by title and status and no Task detail; the Captain its Ship and the Ship's Tasks; the Commander its one Task and its Targets; the Fighter its one Target.
  - Every Ship has a Captain, small or big; D5's size rule no longer decides whether a Ship has one.
  - Each fleet's First Mate is shown in that fleet's tree (`fleetctl topology` and the FleetView Fleet topology panel), so with a First Mate on both machines both are seen, one under each fleet, and a fleet with none running says so.
  - The Vice Admiral's watcher checks stay as checks; they are not an agent and not a rank.
  - The Orchestrator is one agent (`fleetctl orchestrator start`) in its own folder of the fleet home, on whichever machine starts it first; a start anywhere else is refused while it runs. Its orders reach a First Mate, and a First Mate's reports reach it, through the team chat each machine's watcher already delivers (`fleetctl orchestrator order <fleet> <line>`, `fleetctl orchestrator report <line>`). The plan does not fix which machine hosts it.
  - Each Captain reports to its Planet's Admiral (`fleetctl captain send <ship> <line> --to admiral`), and each Admiral to its fleet's First Mate (`fleetctl admiral send <planet> <line> --to first-mate`).
- Changed by D31 (2026-12-20, task P10.SS1.SH1.T214): every layer is an orchestrator of its level. The Director becomes a layer between the Orchestrator and the machine agents, each Space Station gets its own feature agent, and a question goes up one level at a time. The code still runs the D18 chain until the D31 tickets are built.

## D19. Which files the merge guard protects

- Choice: The recommended guarded defaults for every supported ecosystem, which a charter can add to but never switch off.
- Answered: 2026-12-01.
- What the Fleet Admiral said, in plain words: yes to all of it (his answer to every recommendation in the two grilling rounds on the d33728a review fixes).
- Plan's reading: A branch that changes a guarded file is refused unless its Task names that file. The defaults are JavaScript and TypeScript (`biome.json`, `biome.jsonc`, `tsconfig.json`, `package.json` scripts, `eslint.config.*`, `.eslintrc*`, `vitest.config.*`, `jest.config.*`), Python (`ruff.toml`, `.ruff.toml`, `pytest.ini`, `tox.ini`, `mypy.ini`, `.flake8`, plus the tool sections of `setup.cfg` and `pyproject.toml`), Go (`.golangci.yml`, `.golangci.yaml`), Rust (`clippy.toml`, `rustfmt.toml`, `.rustfmt.toml`) and any ecosystem (`Makefile`, `justfile`, `.pre-commit-config.yaml`). `pyproject.toml` and `setup.cfg` are guarded by tool section only (`[tool.*]` tables; `[flake8]`, `[tool:pytest]`, `[mypy*]` sections), the way only `package.json` scripts are guarded. The charter's `guarded` list always adds to the defaults and never replaces them.

## D20. An agent started from FleetView without a Task

- Choice: Give it a Task in a standing Ad hoc Ship and dispatch it like any other.
- Answered: 2026-12-01.
- What the Fleet Admiral said, in plain words: yes to all of it (his answer to every recommendation in the two grilling rounds on the d33728a review fixes).
- Plan's reading: The Task goes in the Spacedock's Ad hoc Ship (Planet "Ad hoc" > Space Station "Ad hoc" > Ship "Ad hoc", created on first use, mirroring the standing Bugs Ship), titled with the message's first line and described by the whole message, then dispatched with `fleetctl dispatch` into its own Berth. Its work follows the normal check, accept and merge flow; no agent started from FleetView runs in the main checkout.

## D21. When `fleetctl doctor` fails

- Choice: Exit 1 only when FleetCommand cannot run.
- Answered: 2026-12-01.
- What the Fleet Admiral said, in plain words: yes to all of it (his answer to every recommendation in the two grilling rounds on the d33728a review fixes).
- Plan's reading: `doctor` exits 1 for a missing herdr-core, a missing herdr-app, or no Ship Class program at all. One missing optional Ship Class program is reported as information only and does not fail the exit code.

## D22. What the first release ships

- Choice: v0.1.0 with macOS and Windows binaries only, marked pre-release.
- Answered: 2026-12-01.
- What the Fleet Admiral said, in plain words: yes to all of it (his answer to every recommendation in the two grilling rounds on the d33728a review fixes).
- Plan's reading: `package.json` already says 0.1.0. macOS signing, a spending decision, stays open until the owner has read the unsigned-binary report.

## D23. Where the stand-in harness lives

- Choice: It moves out of the product with the dev gates.
- Answered: 2026-12-01.
- What the Fleet Admiral said, in plain words: yes to all of it (his answer to every recommendation in the two grilling rounds on the d33728a review fixes).
- Plan's reading: The dev gates, the zero-token check and the stand-in harness leave the product source for a dev folder with its own entry. From a source checkout `fleetctl dev ...` works as before; a compiled binary contains no gate code and says that dev commands need a source checkout.

## D24. How the macOS release download is signed

- Choice: Ad hoc signature (free), with Gatekeeper instructions in the docs.
- Answered: 2026-12-01.
- What the Fleet Admiral said, in plain words: an ad hoc signature, which is free, with Gatekeeper instructions in the docs (his answer to decision 5 of the d33728a review fixes).
- Plan's reading: No Apple Developer ID and no notarization. The release keeps the ad hoc signature `bun build --compile` gives it. The README and the Installation Guide say how to run a browser-downloaded `fleetctl` (Open Anyway, or `xattr -d com.apple.quarantine`); the download scripts fetch with `gh release download`, which sets no quarantine mark. `fleetctl doctor` on a release install no longer tells the user to run `bun run upgrade`, which needs a source checkout.

## D25. An operating-system boundary around the Berth

- Choice: A setting the owner chooses, on the PC and the Mac, off by default.
- Answered: 2026-12-01.
- What the Fleet Admiral said, in plain words: make this sandboxing a setting the user can choose, on the PC and Mac editions, and have it off for him by default.
- Plan's reading: This answers decision 3 of `docs/adr/0002-ship-class-approvals-and-the-berth-boundary.md`. The setting is `berth_sandbox` in the fleet home's `settings.json`, set with `fleetctl sandbox on|off` or in FleetView's Settings; unset is off, and off leaves every Commander's launch as it was. On, a Commander can write only inside its Berth, the repository's git folder, the ledger and inbox, the temp folders and its harness's own folders. macOS enforces it with `sandbox-exec`. Windows has no boundary yet: the setting cannot be turned on there, and how Windows enforces it is a separate question back to the Fleet Admiral.

## D26. How Windows enforces the Berth sandbox

- Choice: A separate Windows account for Commanders.
- Answered: 2026-12-01 (question P9.SS2.SH3.T10.D1).
- What the Fleet Admiral said, in plain words: Commanders get a separate Windows account.
- Plan's reading: This completes D25 on the PC. With the setting on, the PC starts every Commander as one low-rights local account, `FleetCommander`, which may write only to the Berths (`.fleet\spacedock`), each repository's `.git` folder and the ledger (`.fleet\ledger`). An administrator sets the account up once with `fleetctl sandbox setup --apply`; without `--apply` the command only prints what it would run. Until it is set up, `fleetctl sandbox on` is refused on Windows and a dispatch with the setting on is refused. The setting stays off by default. Each harness has to be signed in again under that account. Source: `src/berth-sandbox-windows.ts`; the record is decision 3 of `docs/adr/0002-ship-class-approvals-and-the-berth-boundary.md`.

## D27. The version number comes from the plan

- Choice: MAJOR.MINOR.PATCH counted from the plan's epics and features, starting at 0.7.3.
- Answered: 2026-12-03.
- What the Fleet Admiral said, in plain words: he asked whether the version number should be updated to match the changes, since both computers reported version 0.1.0 without being on the same version, which seemed out of sync. He ordered the version number recalculated from the epics and features, the docs and the release updated to prepare for publishing the docs, and the work committed, pushed and merged to GitHub so everything is aligned and organized.
- Plan's reading: MAJOR stays 0 until the Fleet Admiral calls a 1.0 release. MINOR is the number of finished phase epics (P1 to P7 on 3 Dec 2026); the standing epics, Bugs, Default epic and Owner decisions, never count, and P8 Delivery stays open while Linux is in progress. PATCH is the number of finished features in the phase epics still open (P8.SS1, P8.SS2 and P9.SS1 on 3 Dec 2026). A feature is finished when it is done or every one of its Tasks is. So the version is 0.7.3. The number changes only when an epic or a feature finishes; `fleetctl --version` keeps printing the commit and date, which tell two builds of one number apart. `bun run version:plan` counts it from the PC's plan (`fleetctl plan export`), and `--write` sets `package.json` and the changelog. The release now carries the Linux archives as well as macOS and Windows, which D22 left out of 0.1.0. Mirror of PC task P9.SS2.SH3.T11, built as P2.SS1.SH1.T50.

## D28. How Linux enforces the Berth sandbox

- Choice: Landlock, applied by a small launcher built into `fleetctl`; not bubblewrap.
- Answered: 2026-12-03, by the supervisor under D25 (the G6 design, `.scratch/install-and-linux/10-g6-linux-berth-sandbox-report.md`, accepted that day).
- The Fleet Admiral's words: none. D25 already decided that the Berth sandbox is a setting, off by default; this only says how Linux enforces it.
- Plan's reading (from task P2.SS1.SH1.T49; not the Fleet Admiral's words): Landlock was chosen because bubblewrap needs unprivileged user namespaces, which were blocked (`Operation not permitted`) on all six tested distributions (Ubuntu, Debian, Fedora, Rocky, Arch, Ubuntu x86_64, in the Mac's Linux containers), and `bwrap` was installed on none of them. Landlock needs no privileges, no namespaces and no package. With the setting on, dispatch (and the watcher's restart) starts `fleetctl sandbox exec --write <folder>... --file <file>... -- <harness>`: it restricts its own thread to writing inside the same boundary as on macOS (plus `/dev` and Linux's temp folders), then `execvp`s the harness, which inherits the boundary and cannot lift it. Reads, the network and starting programs stay allowed. A rule folder that does not exist is skipped, and only the rights the kernel's Landlock ABI knows are handled. It needs Landlock ABI 2 (kernel 5.19+), because ABI 1 refuses every rename across folders and git needs those; where Landlock is missing or older, `fleetctl sandbox on` is refused and a dispatch with the setting on is refused, so nothing runs unbounded. The setting stays off by default. Codex's own Linux sandbox is bubblewrap and fails the same way, so inside the Berth sandbox Codex gets `--sandbox danger-full-access`, as on macOS. Source: `src/berth-sandbox-linux.ts`; the record is decision 3 of `docs/adr/0002-ship-class-approvals-and-the-berth-boundary.md`.

## D29. Accepted work lands automatically

- Choice: Landing is built into `fleetctl`, not left to the supervisor: with the charter's `[land] auto = true`, accepting a Task merges, marks done, tears down, pushes and runs the post-land steps at once, and a conflict gets its own catch-up worker.
- Answered: 2026-12-03 (task P2.SS1.SH1.T57, mirror of PC task P10.SS1.SH1.T41).
- What the Fleet Admiral said (3 Dec 2026, 05:02 to 05:05 CST), in plain words: he had already ordered that finished work be committed, pushed and merged, and had repeated it 1000 times that week; he should not have to keep asking for it after ordering it made standard procedure; and although it had been put in the rules and memory, it still failed every time.
- Plan's reading (from task P2.SS1.SH1.T57; not the Fleet Admiral's words): the rule lived only in the supervisor's memory and the charter's prose, so it failed whenever the supervisor was busy, a merge conflicted or a chain of background merges stopped. `[land] auto = true` is on for every spacedock this owner commissions (`fleetctl commission` writes it; `fleetctl land setup` writes it into FleetCommand, TrailNotes, OpenTiles and MemPalace, MemPalace with `push = false` because its origin is the public upstream). `fleetctl task accept` then runs the landing through a per-spacedock queue, one at a time, never two merges racing: `ship merge` under the charter's merge policy, the Task done, teardown, `git push` of the default branch (unless `push = false`), then the charter's `[land] after` commands (for FleetCommand, `bun run upgrade` on every paired Sector), each a ledger event. A conflict or a failed check never just stops: a catch-up worker is dispatched on the same branch with the fixed brief "merge main into this branch, keep both sides, run the check, report done" on the cheapest model, and the Task lands when it reports done. `fleetctl land status` lists anything accepted and not landed with how long; bearings and the Dashboard show it, and the watcher wakes the First Mate when anything has waited more than 10 minutes. The First Mate's job becomes accept; landing is automatic (supervisor contract, section 4). Source: `src/land.ts`.

## D30. Fleet membership is shared by every machine

- Choice: Every machine keeps the fleet's member list (`fleet-members.json` in its fleet home) and merges it with every machine it reaches, so a machine added, renamed or removed on any machine reaches all the others. Each machine keeps its own way of reaching the others; a machine reached only from one machine (a container at `127.0.0.1` on the Mac) is listed elsewhere as reached through that machine.
- Answered: 2026-12-03 (task P2.SS1.SH1.T65, mirror of PC task P10.SS1.SH1.T52).
- What the Fleet Admiral said (3 Dec 2026, 14:14 CST), in plain words: on this computer he sees only the Mac, while on the Mac he sees all the Docker containers and the laptop. When he adds a machine to the fleet, it should replicate to every other machine in the fleet.
- Plan's reading (from task P2.SS1.SH1.T65; not the Fleet Admiral's words): each herdr-core kept its own machine list, so the PC listed only the Mac while the Mac listed the PC, six Linux containers and the laptop (as `192.0.2.30`). herdr-core is not changed; FleetCommand keeps the shared list beside it. A member is keyed by its herdr-core id, so one machine under two names or addresses is one member, never two. Its name and its removal are last-writer-wins on the time of the command that changed them (a removal is kept as a mark, so a machine that was offline cannot bring it back); what a core merely holds never overrides a command. Each machine records its own target for each member, and never changes a target its own core already uses; a machine that lacks a member adds it with another machine's target, except a loopback or `--via` target, which only its recorder can use, so that member is listed as reached through it and commanded through it (`fleet ls` and `--fleet` ask that machine's fleetctl). `fleetctl sector add`, `sector rm` and the new `sector rename` share their change at once; `fleetctl sector sync` shares by hand, and the watcher shares every five minutes, so a machine that was offline catches up when it is next reachable. A sync sends the list to each connected machine's own fleetctl (`fleetctl sector merge --json`), which merges, applies and answers but never sends on, so nothing loops; up to three rounds reach a machine added in an earlier round. A machine removed with `hc machine rm` alone is added back by the next sync: use `fleetctl sector rm`. Source: `src/fleet-roster.ts`, `src/sector-members.ts`.

## D31. Chain of command: every layer is an orchestrator of its level

- Choice: None of the listed options (decision P10.SS1.SH1.T214.D1); the Fleet Admiral wrote his own.
- Answered: 2026-12-20.
- What the Fleet Admiral said, in plain words: he does not care which name is used, First Mate or orchestrator, since they seem the same to him. He, the user, is the top of the pyramid, and every layer below him is an orchestrator of its own level, like upper management, middle management and workers. A worker that needs clarification or does not know what choice to make sends the decision up to the next level: a work item agent asks the task agent, which takes its orders from the sprint agent, then the feature agent, the epic agent, the machine agent, the Director, the Orchestrator and finally him. From the top down he states the goals and required deliverables; agents ask if they need clarity, and otherwise plan and delegate the work down the line to get it done at low cost, with high-quality delivery expected.
- Plan's reading: The owner is the top of the chain. Every layer below him is an orchestrator of its own level, top to bottom: the Orchestrator (one; whether it is called the Orchestrator or the First Mate does not matter to him), the Director, a machine agent for each machine, an epic agent for each Planet, a feature agent for each Space Station, a sprint agent for each Ship, a task agent for each Task and a work item agent for each Target. Each layer takes its orders from the layer above, plans and delegates its work to the layer below, and sends a question it cannot answer, or a choice it does not know how to make, one level up. Orders carry goals and required deliverables; the aim is high-quality delivery at low cost. This changes D18: a Space Station gains its own layer, and the Director becomes a layer of the chain between the Orchestrator and the machines. It also answers decision P10.SS1.SH1.T214.D5 (decisions climb one level at a time) and most of D3 (every layer is an orchestrator). Spec: `.scratch/orchestration-layers/spec.md`.

## D32. How a new ask kicks off

- Choice: Everything goes through grill, spec and tickets (decision P10.SS1.SH1.T214.D2).
- Answered: 2026-12-20.
- What the Fleet Admiral said, in plain words: everything goes through grill, spec and tickets (he chose that option).
- Plan's reading: There is no size gate. Every ask, a bug or a one-line change included, is grilled, specified and ticketed before any build Task starts; only then is the build delegated down the chain (D31). The rule pack's order of work (write-up, grill, spec, tickets, then implement) becomes how FleetCommand starts all work, not only Assimilations. Spec: `.scratch/orchestration-layers/spec.md`.

## D33. How repeated work gets cheaper

- Choice: None of the listed options as given (decision P10.SS1.SH1.T214.D7); the Fleet Admiral rewrote the three options, marking the first as the default and keeping the other two as options.
- Answered: 2026-12-21.
- What the Fleet Admiral said, in plain words: the default is to step down by proof: after 3 passes in a row of its try-it steps on a cheaper route (Haiku, then local through OmniRoute), a template moves to that route, and one failure moves it back up (the recommended option, for predictable quality at the lowest cost shown to work). A fixed route (the rule pack section 13 table) should remain an option: simple, but it never learns what a cheap model can do. So should the owner setting each template's route: full control at the cost of his time.
- Plan's reading: Stepping down by proof is the default for every template: after 3 passes in a row of its try-it steps on a cheaper route (Haiku, then a local model through OmniRoute), the template moves to that route, and one failure moves it back up. Two other modes stay available per template: a fixed route taken from the rank's row of the rule pack section 13 table, which never steps, and a route the owner sets himself, which never steps either. The provider caps still bound every route. Spec: `.scratch/orchestration-layers/spec.md`, section 8.

## D34. The Director stays code; how a question climbs

- Choice: Code that takes the Orchestrator's orders (priorities, caps, which machine) and hands each machine agent its work; a question it cannot answer goes up to the Orchestrator (decision P10.SS1.SH1.T214.D10). The Fleet Admiral added words of his own.
- Answered: 2026-12-21.
- What the Fleet Admiral said, in plain words: code takes the Orchestrator's orders (priorities, caps, which machine) and hands each machine agent its work, and a question it cannot answer goes up to the Orchestrator (the recommended option: the same job for zero tokens, since placement is arithmetic rather than judgement, which matches his low-cost aim). He added how a question climbs: a work item agent that does not understand something asks the task manager, which asks the sprint manager, which asks the feature manager, which goes to the epic manager, which goes to the fleet orchestrator, which comes to the First Mate and him for clarity.
- Plan's reading: The Director is zero-token code. It places work on machines within the caps the Orchestrator sets and hands each machine agent its work; a placement it cannot make goes to the Orchestrator as a question. A question climbs the plan, one level at a time: work item agent (Fighter) to task agent (Commander) to sprint agent (Captain) to feature agent (Commodore) to epic agent (Admiral) to the Orchestrator, and from the Orchestrator to the First Mate and the owner. The machine agents and the Director place work; they are not on a question's path. The Orchestrator and the First Mate are one role (D31). Spec: `.scratch/orchestration-layers/spec.md`, sections 2 and 5.

## D35. The window's live values are a cached feed: changes within seconds, a full check every 5 minutes

- Choice: Every page draws at once from the last cached values. A change made on one machine shows in the other machines' open windows within seconds, and only what changed is read. The window checks everything against the live store every 5 minutes and at once when the owner clicks; a check that fails keeps the cached values and shows a small "as of" time. Nothing waits for the whole store to load before drawing, and no size limit drops data.
- Answered: 2026-12-21 (task P10.SS1.SH1.T231); the 5 minutes on 2026-12-23, in place of the couple of minutes of 21 Dec, which was needless load. The changes within seconds are from the rebuild spec (task P30.SS1.SH1.T74).
- What the Fleet Admiral said (21 Dec 2026, 08:49 to 08:50 CST), in plain words: all he wanted was a data store with the values cached, so that he would stop seeing broken and blank screens and would always have the most recent information, polled from the server, updated every couple of minutes or on a click, as simply as RSS feeds work. He wants the live store, and wants it to work; whether it is 1MB or 20MB does not matter as long as it works.
- Plan's reading (from task P10.SS1.SH1.T231; not the Fleet Admiral's words): on 21 Dec the PC and Mac windows sat on "the live store is not answering" or "reading every value" for hours. Each window asked the store to push all of its ~17,000 values (13 MB) at once and then follow every change; the Herdr window's socket could not take the burst, so the store closed it ("Write Error", "Client Closed") every second or two, about 1,000 times since 06:09, and a window whose socket died part way waited forever. Since then the window polls (`mods/fleet-view/livestore.js`): every 5 minutes, at once on a page change or Enter on the status bar's live entry, and every 3 s after a poll that failed, it connects, reads what its page needs in pages of at most 400 values or 256 KB, reads the Ship's Log tail and disconnects; every wait has a time limit. A full poll of the real store's size takes about 8 s in the real window. The values are saved to `live/last.json` after each poll that changed one, and a new window draws that copy at once. The store allows 64MB a message (`containers/live-store/nats.conf`), and the feed leaves out only a value over that.
- Plan's reading of the changes within seconds (task P30.SS1.SH1.T74; not the Fleet Admiral's words): the push of 21 Dec failed because the store chose how much to send. Now the window keeps one link open between polls and the store sends it no value. For each stream its page reads, the window asks for one notice of the next change: the change's headers, not its value. Then it reads what came after its last place, in the same small pages as a poll, and asks for the next notice, at most once a second. So a burst of any size is one notice and some pages the window asked for. A link that is lost is tried again every 3 s; meanwhile the last values stay, with the time they are from, and the polls go on as before.
