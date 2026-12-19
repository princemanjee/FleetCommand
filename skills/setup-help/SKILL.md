---
name: setup-help
description: Walk the owner through setting up FleetCommand on a machine or a repository, and find what is wrong when a command refuses. Use when someone asks how to get started, why dispatch will not run, or whether the setup is healthy.
---

# Setup help

Run the checks and read what they say; do not guess from memory.

1. **Is fleetctl there?** `fleetctl --version`. If not, the install scripts are `scripts/install.sh` (macOS, Linux) and `scripts/install.ps1` (Windows); `fleetctl upgrade` brings an install up to date.
2. **Is the machine healthy?** `fleetctl doctor` names what is missing: programs, sign-ins, the fleet home. Do the step most likely to block first, such as a login or a credential.
3. **Is the repository registered?** `fleetctl spacedock ls` lists them. Register one with `fleetctl commission <path>`. A Task is dispatched only from a registered repository that has it in its plan.
4. **Is the interface installed?** `fleetctl install ui` puts the layouts and mods in the Herdr home; running it again upgrades them.
5. **Is a Task ready?** `fleetctl task show <id>` shows its status, skills and acceptance; `fleetctl status` shows where everything is. A dispatch refused with `missing_skill` names the skill and the folders searched.
6. **After a restart,** `fleetctl recover` checks the Tasks and says what to run next.

Report the finding in plain words: what is wrong, the one command that fixes it, and what to look for afterwards. Never put a secret in the answer.
