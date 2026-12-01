# Spec: review fixes from commit d33728a

Status: ready-for-agent

Source: the handoff "FleetCommand Handoff: Review Fixes (Merge Guard, Agent Boundary, Doctor, Releases, Dev Code)", reviewed against `main` at `d33728a` (2026-11-30), and the owner's answers to two grilling rounds on 2026-12-01 ("yes to all" to every recommendation).

## Problem Statement

The review of `d33728a` found five gaps that matter to the owner and to anyone else who installs FleetCommand:

- The merge guard protects lint and test configuration only for TypeScript tooling. In a Python, Go or Rust Spacedock, a Commander's branch can weaken the very check it is judged by (delete `ruff.toml`, loosen `pytest.ini`) and still merge, as long as the weakened check passes.
- An agent started from FleetView runs in the Spacedock's main checkout, not in a Berth. It gets no Task, no task branch, no brief and no ledger record, so its work lands straight in the primary checkout and nothing about it can be checked, accepted or merged. How each Ship Class answers command approvals when nobody is at the keyboard is not written down, and nothing at the operating-system level keeps an agent inside its Berth.
- `fleetctl doctor` does not tell a new user whether the things FleetCommand cannot run without are present. On a machine with no Herdr it printed fourteen lines, ten about REA, and none said that herdr-core was missing or which agent programs were found.
- There is no release. No tags, no published binaries: installing FleetCommand means cloning `main` and building with Bun.
- About 5,400 lines of dev gates (acceptance runs for FleetCommand's own development) are compiled into every `fleetctl` binary, and product code depends on a dev file.

## Solution

From the owner's side, after this work:

- The merge guard refuses a branch that changes a guarded file of any supported ecosystem (JavaScript/TypeScript, Python, Go, Rust, plus build files every repository has) unless the Task names that file. A Spacedock's charter can add its own guarded files; it can never switch the defaults off.
- Every agent started from FleetView runs in a Berth through `fleetctl dispatch`. An agent started without a Task gets one, created in the Spacedock's standing Ad hoc Ship, and its work goes through the normal check, accept and merge flow. How each Ship Class handles approvals is recorded in an ADR; whether to add an operating-system boundary is decided by the owner after reading it.
- `fleetctl doctor` prints the essentials first, one line each: herdr-core, herdr-app, the installed `fleetctl`, git, each Ship Class program, the watcher. It exits 1 when FleetCommand cannot run (no core, no app, no Ship Class program at all). REA lines appear only on request or when the plan holds an Assimilation.
- `v0.1.0` is published as a pre-release with macOS and Windows binaries, checksums and a changelog, and the installers can download it instead of cloning. The publish is proven by a dry run; the real publish happens only when the owner says "publish v0.1.0".
- The dev gates live outside the product. From a source checkout `fleetctl dev ...` works as before; a compiled binary answers that dev commands need a source checkout, and contains no gate code.

## User Stories

Merge guard (Workstream A)

1. As the Fleet Admiral, I want a branch that deletes `ruff.toml` in a Python Spacedock to be refused at merge, so that a Commander cannot pass its check by weakening it.
2. As the Fleet Admiral, I want the same protection in Go (`.golangci.yml`) and Rust (`clippy.toml`, `rustfmt.toml`) Spacedocks, so that the guard does not depend on the language I happen to use.
3. As the Fleet Admiral, I want `Makefile`, `justfile` and `.pre-commit-config.yaml` guarded in every Spacedock, so that build and hook files that run the check are covered everywhere.
4. As the Fleet Admiral, I want only the tool sections of `pyproject.toml` and `setup.cfg` guarded, so that an ordinary dependency change is not refused.
5. As the Fleet Admiral, I want the file a check step runs (for example a check script inside the repository) treated as guarded, so that a branch cannot hollow out the check by editing the script it calls.
6. As the First Mate, I want a change to a guarded file allowed when the Task's text names that file, so that intended config changes still merge.
7. As the Fleet Admiral, I want to list extra guarded files in a Spacedock's charter, so that project-specific config is protected too.
8. As the Fleet Admiral, I want my charter list to add to the defaults and never replace them, so that guarding one extra file never silently unguards the language defaults.
9. As the Fleet Admiral, I want a charter `guarded` entry that is absolute, climbs out with `..`, or is not a string to be a charter error, so that the guard cannot be pointed outside the repository.
10. As the First Mate, I want the refusal to keep today's wording (one line per file, saying deletes, adds or changes) and keep writing the merge-refused record, so that existing screens and habits keep working.
11. As the Fleet Admiral, I want TypeScript Spacedocks to behave exactly as today, so that this change breaks nothing that works.
12. As a reader of the manuals, I want the `guarded` key in the charter reference and the merge guard description updated, so that the documentation matches the behaviour.

Agent boundary (Workstream B)

13. As the Fleet Admiral, I want pressing Start on an agent that has a Task to run `fleetctl dispatch` for that Task, so that the agent works in a Berth on its task branch with a brief and a record.
14. As the Fleet Admiral, I want every FleetView entry point that starts an agent (actions, the Agents view, chat, the dashboard, forms) to go through dispatch, so that there is no side door into the main checkout.
15. As the Fleet Admiral, I want an agent started from the first chat message or the New Agent form to get a Task created for it, so that its work is tracked like any other.
16. As the Fleet Admiral, I want those Tasks to sit in a standing Ad hoc Ship (Planet "Ad hoc", Space Station "Ad hoc", Ship "Ad hoc"), created the first time it is needed, so that they are grouped the way bug fixes are grouped in the Bugs Ship.
17. As the Fleet Admiral, I want the Task's title to be the first line of my message and its description the whole message, so that I can recognise it later in the plan.
18. As the First Mate, I want Ad hoc work to go through the normal check, accept and merge flow, so that nothing reaches `main` unchecked.
19. As the Fleet Admiral, I want the main checkout to show no changes after an agent started from FleetView commits, so that I know the work went into its Berth.
20. As the Fleet Admiral, I want an ADR that says, for each Ship Class (claude-code, codex, antigravity, opencode, gemini, perplexity), how approvals are answered when nobody is at the keyboard and what, if anything, stops a write outside the Berth, so that I can decide on an operating-system boundary with the facts in front of me.
21. As the Fleet Admiral, I want the same ADR to record plainly that the Berth is a convention, not an operating-system boundary, so that nobody assumes more protection than exists.
22. As a reader of the recipe, I want the note that UI starts bypass the Berth removed once it is no longer true, so that the documentation is accurate.

Doctor (Workstream C)

23. As a new user, I want the first lines of `fleetctl doctor` to say whether herdr-core is found and running, and how to start it if not, so that I know at once why nothing works.
24. As a new user, I want to know whether herdr-app is installed, so that I can install it before anything else.
25. As a new user, I want to see the installed `fleetctl` and its version, so that I know which build I am running.
26. As a new user, I want to see the git version, so that an old git is caught early.
27. As a new user, I want one line per Ship Class program, found or missing, so that I know which agents I can use.
28. As a new user, I want to see whether the watcher is running, so that I know supervision is live.
29. As a script author, I want `doctor` to exit 1 when the core is missing, the app is missing, or no Ship Class program is installed at all, so that automation can stop early.
30. As a user who uses only some agents, I want a single missing optional Ship Class program reported as information that does not fail the exit code, so that `doctor` does not fail on agents I never use.
31. As a user, I want sign-in state shown only where it can be checked without starting an agent program, and otherwise `sign-in: not checked`, so that `doctor` never launches a harness.
32. As a user, I want the REA lines only with `--rea` or when the plan holds an Assimilation, so that the output is about my setup first.
33. As a FleetView screen, I want the `rea` object kept in `doctor --json`, so that screens that read it keep working.
34. As a user, I want the machine checks to run from any folder and, outside a Spacedock, one line saying so with the `fleetctl commission` hint, so that I can run `doctor` before commissioning anything.
35. As a reader, I want the Quick Start and the Support Guide updated to match, so that the first-run steps are right.

Release (Workstream D)

36. As a user without Bun, I want to download a `fleetctl` archive for my system from the Releases page, so that I can install FleetCommand without building it.
37. As a user, I want a SHA-256 checksum file beside the archives, so that I can verify what I downloaded.
38. As the Fleet Admiral, I want the publish to refuse unless the tree is clean and on `main`, and to run the full check and the Sector verification first, so that nothing broken is published.
39. As the Fleet Admiral, I want a dry run that prints every command and changes nothing, so that I can see the publish before it happens.
40. As the Fleet Admiral, I want the real publish (tag and GitHub release) to happen only when I say "publish v0.1.0", so that a public, hard-to-undo step stays mine.
41. As the Fleet Admiral, I want v0.1.0 to include the macOS and Windows binaries only, marked as a pre-release, so that the untested Linux binary is not offered.
42. As the Fleet Admiral, I want a report on what an unsigned macOS binary does on a clean Mac and what the existing signing code already covers, so that I can decide on signing, which may cost money.
43. As a user, I want the installers to offer a download path while keeping the clone path for contributors, so that both kinds of install work.
44. As the Fleet Admiral, I want a report on how `fleetctl upgrade` and `fleetctl sync` should behave for a release install before they change, so that upgrades do not break installs.
45. As a reader, I want "Download" first in the README and the Installation Guide, and a CHANGELOG with a 0.1.0 entry, so that installing is obvious.

Dev gates (Workstream E)

46. As a maintainer, I want the shared self-command helper moved into a small product module, so that product code no longer depends on a dev file.
47. As a maintainer, I want the process-tree helpers the test preload uses moved into their own module, so that tests do not import a dev gate.
48. As a maintainer, I want the dev gates, the zero-token check and the stand-in harness moved out of the product source into a dev folder with its own entry, so that the product source is smaller.
49. As a maintainer, I want `fleetctl dev ...` from a source checkout to work exactly as before, so that development is not disrupted.
50. As a user of the binary, I want `fleetctl dev ...` to say dev commands need a source checkout and exit non-zero, so that the message is clear.
51. As the Fleet Admiral, I want the compiled binary to contain no gate code, and the binary's size before and after reported, so that the saving is real and measured.
52. As a maintainer, I want the dev folder still type-checked and linted, so that moved code does not rot.
53. As a reader, I want the development docs and the help text updated, with `dev` marked source-only, so that they match.

Shared vocabulary and records

54. As a reader of the glossary, I want Ship Class, dev gate, guarded file and Ad hoc Ship defined, so that the terms used across this work mean one thing.
55. As the Fleet Admiral, I want decisions 1, 2, 4, 6 and 7 recorded in the decisions log as D19 to D23 with my words, so that the course is on record.

## Implementation Decisions

Owner decisions (2026-12-01, the owner's words: "yes to all")

- Decision 1 (D19): the guarded defaults per ecosystem are the handoff's sets: JavaScript and TypeScript (`biome.json`, `biome.jsonc`, `tsconfig.json`, `package.json` scripts, `eslint.config.*`, `.eslintrc*`, `vitest.config.*`, `jest.config.*`), Python (`ruff.toml`, `.ruff.toml`, `pytest.ini`, `tox.ini`, `mypy.ini`, `.flake8`, plus the tool sections of `setup.cfg` and `pyproject.toml`), Go (`.golangci.yml`, `.golangci.yaml`), Rust (`clippy.toml`, `rustfmt.toml`, `.rustfmt.toml`), any ecosystem (`Makefile`, `justfile`, `.pre-commit-config.yaml`). `pyproject.toml` and `setup.cfg` are guarded by tool section only (`[tool.*]` tables; `[flake8]`, `[tool:pytest]`, `[mypy*]` sections), the way only `package.json` scripts are guarded today. The charter's `guarded` list always adds to the defaults and never replaces them.
- Decision 2 (D20): an agent started from FleetView without a Task gets a Task in a standing Ad hoc Ship (Planet "Ad hoc" > Space Station "Ad hoc" > Ship "Ad hoc", created on first use, mirroring the standing Bugs Ship), titled with the message's first line, described by the whole message, then dispatched. Its work follows the normal check, accept and merge flow.
- Decision 4 (D21): `doctor` exits 1 for a missing core, a missing app, or no Ship Class program at all; one missing optional Ship Class program is information only.
- Decision 6 (D22): v0.1.0 ships macOS and Windows binaries only, marked pre-release. `package.json` already says 0.1.0.
- Decision 7 (D23): the stand-in harness moves out of the product with the dev gates.
- Still open, decided by the owner after discovery: decision 3 (an operating-system boundary around the Berth) after the Ship Class approvals ADR; decision 5 (macOS signing, a spending decision) after the unsigned-binary report.

Modules

- Charter parser: the `[verify]` table gains a `guarded` key, a list of repository-relative names or globs; strings only, no absolute paths, no `..`; an empty list is allowed.
- Merge guard: the guarded set at merge is built-in defaults plus ecosystem defaults chosen from the files present at the merge base, plus the charter's list, plus any file a `verify.check` step runs inside the repository. Section-level guarding is added for `pyproject.toml` and `setup.cfg` beside the existing `package.json` scripts comparison. The escape hatch (the Task text names the file), the refusal wording and the merge-refused record are unchanged.
- FleetView agent start: the single start function routes through `fleetctl dispatch <task>`. When there is no Task, it first adds one to the Ad hoc Ship through the plan commands, then dispatches. Every caller is moved to this path; no caller opens a terminal on the main checkout.
- Plan store: a standing Ad hoc Ship helper, built the way the standing Bugs Ship helper is, creating the missing Planet, Space Station and Ship in one plan write.
- Doctor: a machine-level essentials section, printed first and runnable outside a Spacedock, reusing the existing core-status and watcher-status checks and the Ship Class list's program names. Sign-in is reported only where a check exists that starts no harness. REA lines move behind `--rea` or the presence of an Assimilation; the JSON keeps the `rea` object.
- Release: a publish command (`release:publish`, named in the Task because it touches `package.json`) that refuses an unclean tree or a branch other than `main`, runs the check and the Sector verification, builds and verifies, packs one archive per included operating system (binary plus UI folders), writes SHA-256 checksums, creates the annotated tag from `package.json`'s version and creates the GitHub release as a pre-release. `--dry-run` prints each command and changes nothing. Only macOS and Windows are packed for v0.1.0.
- Installers: a download path is added to both new-machine installers; the clone path stays.
- Self-command helper: extracted from the phase 1 gate into a small product module; the watch CLI and tests import it from there.
- Process-tree helpers: extracted from the phase 3 gate into a module shared by the gate and the test preload.
- Dev entry: the six dev files move to a top-level dev folder with its own entry exporting the dev command runner. The product CLI loads it only at run time, only when the entry exists on disk next to the source; in a compiled binary `fleetctl dev` prints the source-only message and exits non-zero. If a computed-path dynamic import still lets the bundler pull the dev folder into the binary, the Commander may use any other method (marking the folder external, a separate build entry) that passes the acceptance checks; no need to come back to the owner.
- Stays in the product: the no-mistakes validation gate, `fleetctl migrate` (both migrations; they move a shared service to another Sector), and `fleetctl import firstmate`.
- Guarded files touched by this work must be named in each Task's text (`package.json`, `tsconfig.json`, `biome.json`), or the merge guard refuses the branch.

Plan and process

- One Space Station, "Review fixes (d33728a)", with five Ships (A merge guard, B agent boundary, C doctor, D release, E dev gates), one Task per lettered item. Every Ship has a Captain (D18). Commanders use the charter's default Ship Class and model routes.
- Order: E1 first; A and C in parallel; B1 and D2 run at once as scout Tasks (report only); B3 waits on nothing further (decision 2 is made); B5 waits on decision 3; D's signing work waits on decision 5; D's publish Task goes last so the release includes the rest.
- A docs Task in Ship E adds the four glossary terms (Ship Class: an agent program FleetCommand can launch for a Commander, such as claude-code or codex; dev gate: an acceptance run for FleetCommand's own development, available only from a source checkout; guarded file: a lint, test or check config file a branch may change only when its Task names it; Ad hoc Ship: the standing Ship in a Spacedock's plan that holds a Task for each agent started from FleetView without one) and records D19 to D23.
- Programs start from argument lists, never a shell string, on macOS and Windows. No GitHub Actions; release work runs on the owner's machines.

## Testing Decisions

What makes a good test here: drive the product from the outside, the way the owner or the First Mate would, and assert on what they would see (exit codes, printed lines, ledger records, files in the Berth or the main checkout, commands issued). Never reach into a module's internals, and never touch the real machine, the real fleet home or the network.

Seams (agreed with the owner):

1. The `fleetctl` command entry, against commissioned scratch repositories in a temporary folder.
   - Merge guard: a Python fixture whose branch deletes `ruff.toml` is refused; the same change merges when the Task names the file; a dependency-only change to `pyproject.toml` merges; a change to a `[tool.ruff]` table is refused; a charter `guarded` entry is honoured and does not drop the defaults; Go and Rust fixtures are refused for their files; a check script run by `verify.check` is guarded; the TypeScript cases still pass unchanged; invalid `guarded` entries are charter errors. Prior art: the existing ship merge guard tests and the charter tests.
   - Doctor: stand-in runners for the core, the app, the watcher and each Ship Class program; essentials printed first; exit 1 for a missing core, a missing app, or no Ship Class program; exit 0 with one optional program missing; no REA lines by default and back with `--rea`; the `rea` object present in JSON; the not-a-Spacedock line outside one; no agent program ever launched. Prior art: the existing doctor tests.
   - Dev gates: from source, `dev gate 1` routes as before; the source-only refusal and its non-zero exit when the dev entry is absent. Prior art: the existing dev gate and CLI tests.
2. FleetView's stub harness (the shared FleetView stand-ins).
   - Pressing Start for an agent with a Task issues `fleetctl dispatch <task>` and no direct terminal open on the main checkout, for every caller.
   - Starting an agent with no Task first adds a Task to the Ad hoc Ship (title from the first line, description the whole message, Ship created on first use), then dispatches it.
   - Prior art: the existing FleetView tests that use the stand-ins.
3. The release script with a stand-in command runner.
   - Refuses an unclean tree and a branch other than `main`; runs check, Sector verification, build and verify in order; packs macOS and Windows only; writes checksums; the dry run prints every command and creates no tag and never calls `gh`; the release is created as a pre-release.
   - One slow check: build the binary and search it for gate text (for example `phase 5 gate`); expect nothing; report the size before and after.
   - Prior art: the existing release tests.

The two discovery Tasks (Ship Class approvals ADR, unsigned macOS binary report) produce documents, not code, and carry no tests. `bun run check` must pass on every branch with no new lint warnings.

## Out of Scope

- The test suite installing `rea-agents` and `frida` on the machine (review item 1), by the owner's choice.
- Moving `fleetctl migrate starfleet-command`, `fleetctl migrate memory-alpha` or `fleetctl import firstmate` out of the product: they are product features (the review was wrong to call the migrations one-time).
- Building any operating-system boundary around the Berth before the owner answers decision 3.
- Any macOS signing work that costs money, or any signing choice, before the owner answers decision 5.
- A Linux binary in v0.1.0.
- The real publish of v0.1.0 (tag and GitHub release) until the owner says "publish v0.1.0".
- Changing `fleetctl upgrade` or `fleetctl sync` before the report on release installs is read.
- Tidy-ups or hardening not listed here: each becomes its own follow-up Task.

## Further Notes

- Every file and line reference in the handoff is from `d33728a`. `main` was still at `d33728a` when this spec was written; each Commander confirms references at its branch's base before acting.
- One Task per lettered item; workstreams are not combined in one branch.
- The main technical risk is E4: whether Bun bundles the dev folder despite a computed import path. E4's acceptance check (no gate text in the binary) catches it.
- `.scratch/` is committed and the repository will be public later: no secret or private detail goes in this spec, its issues or their comments.
