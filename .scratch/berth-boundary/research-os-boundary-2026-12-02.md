# Research: an operating-system boundary around an agent's working folder (P9.SS2.SH5.T2)

Scout notes for Decision 3 in `docs/adr/0002-ship-class-approvals-and-the-berth-boundary.md`.
Source: one Perplexity answer, 2026-12-02 (session https://www.perplexity.ai/session/1dbefe25-b142-48da-adfa-583cf9f33b1d). Not verified by a test on our machines.

## Primitives per operating system

- **Linux.** bubblewrap: a mount namespace, whole filesystem bound read-only, the writable folder bound back with `--bind` (Codex uses `--ro-bind / /`). Landlock: kernel LSM, path-based, kernel 5.13+, no root. seccomp-bpf with `no_new_privs`: syscall filter. Containers (Docker, Podman): full isolation with a bind-mounted folder.
- **macOS.** `sandbox-exec` with a Seatbelt (SBPL) profile: built in, kernel-enforced, marked deprecated but still used by all three agents. App Sandbox is entitlement-based for signed apps and does not suit arbitrary CLI children (Perplexity's own reasoning, uncited).
- **Windows 11.** AppContainer (low-privilege token plus capability SIDs, folder access granted by ACL), Windows Sandbox (disposable lightweight VM with one mapped host folder; strong but heavy), or restricted token plus ACLs. Perplexity found no 2026 source showing any of the three agents using AppContainer or Windows Sandbox; that part is uncited.

## How each agent sandboxes itself

| Agent | macOS | Linux | Windows |
|---|---|---|---|
| Codex CLI | Seatbelt | bubblewrap + seccomp-bpf; Landlock as legacy fallback | native sandbox using restricted tokens and ACLs, or the Linux sandbox in WSL2 (details from third-party blogs) |
| Claude Code | Seatbelt, built in | bubblewrap + socat, which you install | native Windows runs commands unsandboxed; use WSL2 |
| Gemini CLI | `sandbox-exec`, `permissive-open` profile: writes confined to the project folder, broad reads and network allowed | Docker or Podman with `-s` (also gVisor/runsc, LXC) | Docker or Podman |

## Can git commit inside the sandbox?

- **Codex CLI: no, by default.** The workspace is writable but `.git` and `.codex` stay read-only on every OS (OpenAI's Windows example keeps `C:\work\demo\.git` read-only while `C:\work\demo` is writable; on Linux via `--ro-bind`, also covering a resolved `gitdir:` path). A commit needs an approved escalation. An `allow_git_write = true` setting is mentioned by one third-party article, not confirmed in official docs.
- **Claude Code: yes.** Workspace writes allowed; for a linked git worktree it also allows writes to the main repo's shared `.git` directory, so commits update refs and the index. No `.git` write block documented. Relevant to us: Berths are linked worktrees, so a Berth's `.git` lives in the primary checkout.
- **Gemini CLI: yes, by inference.** Seatbelt confines writes to the project folder and `.git` is inside it; no `.git`-specific protection found. In a container only if the repo is mounted writable and git is configured inside.

Perplexity's own caveat: defaults change between releases; verify with a test commit.

## Sources (as cited by Perplexity)

- OpenAI, Inside the Codex sandbox: https://openai.com/index/inside-the-codex-sandbox/
- ChatGPT Learn, Sandbox: https://learn.chatgpt.com/docs/sandboxing?surface=app
- Claude Code Docs, Configure the sandboxed Bash tool: https://code.claude.com/docs/en/sandboxing
- Gemini CLI sandbox docs: https://geminicli.com/docs/cli/sandbox/ , https://google-gemini.github.io/gemini-cli/docs/cli/sandbox.html , https://github.com/google-gemini/gemini-cli/blob/master/docs/cli/sandbox.md
- Codex sandbox internals (third party): https://backgrind.com/blog/codex-cli-sandbox-modes/ , https://codex.danielvaughan.com/2026/04/08/codex-sandbox-platform-implementation/ , https://codex.danielvaughan.com/2026/05/03/codex-cli-sandbox-internals-seatbelt-bubblewrap-landlock-windows-dacl/ , https://blog.checo.cc/en/posts/AI/9 , https://deepwiki.com/openai/codex/5.6-sandboxing-implementation , https://www.shippingskool.com/guides/codex-sandbox-permissions
- Claude Code guide (third party): https://github.com/FlorianBruniaux/claude-code-ultimate-guide/blob/main/guide/security/sandbox-native.md
- Gemini CLI guides (third party): https://getagenttools.com/blog/gemini-cli-sandbox/ , https://agentatlas.dev/guides/gemini-cli-sandbox/
