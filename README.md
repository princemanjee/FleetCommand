# FleetCommand

A cross-platform agent orchestration tool that runs the same way on Windows, macOS and Linux.

Status: specification only. Nothing is built yet.

## Specification

The tool must:

1. Have an interface like herdr.
2. Have the dashboard and intelligence of HyperView and Nightdrive.
3. Have the tools of firstmate.
4. Use tools like OmniRoute and MemPalace natively.
5. Have the task management and DevOps tools of HyperView.

It must run on both PowerShell-centric (Windows) and Bash-centric (macOS, Linux) machines, where HyperView today is PowerShell-centric and firstmate is Bash-centric.

The working model: firstmate is the single point of conversation, and it uses HyperView-style projects to direct teams of agents. Existing firstmate projects become sub-projects under it.

## Blueprint

`docs/blueprint.html` is the design blueprint this project starts from. Open it in a browser. In summary it proposes:

- **Chain of command.** One conversational liaison (the First Mate) above per-repository orchestrators (Ship Captains), persistent domain workers, and short-lived workers for small tasks.
- **One cross-platform binary.** `fleetctl` replaces the shell-specific scripts on both sides, speaking to herdr-core, with PowerShell, Bash and Zsh all supported.
- **Work inside the existing repository.** Each project keeps a hidden `.fleet/` folder holding its charter, its worker checkouts, its memory and its event ledger. No second copy of the repository is cloned elsewhere.
- **Routing and memory built in.** OmniRoute picks the model tier per role and enforces budget caps; MemPalace gives each repository its own memory that agents wake from cheaply.
- **Command dashboard.** herdr UI mods plus a Nightdrive-style view of fleet topology, blocked agents, spend and pull request approval.
- **Four build phases over eight weeks:** the in-repository silo and cross-shell core; the First Mate bridge to sub-projects; OmniRoute and MemPalace; the dashboard.

The blueprint's figures and component claims are a starting point and have not been checked against the current versions of the tools it names.

## Source tools

- firstmate: https://github.com/kunchenguid/firstmate
- herdr-core and herdr-app: https://github.com/herdrdev
- OmniRoute: https://github.com/cheaper-inference/OmniRoute
- MemPalace: https://github.com/mempalace/mempalace
- Nightdrive: https://github.com/nightdrive-sh/nightdrive
- HyperView: the Hyper-View mod for herdr-app
