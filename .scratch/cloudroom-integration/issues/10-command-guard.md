# 10: Command guard in every Berth

**Feature:** Safety guards: command guard and disk guard (review #7, #27). **Sprint:** Command guard and disk guard.

**Plan Task:** P15.SS3.SH1.T1

**What to build:** One rules module and a Bun hook script. Dispatch writes it into each Berth's Claude Code settings (PreToolUse on Bash and PowerShell) and Codex's hook config. POSIX and Windows rule sets: wiping or formatting a disk, deleting the root or a home folder, deleting a hosted repository, fork bombs. A refusal tells the agent not to retry and to report blocked, and appends guard.refused (filed to MemPalace). Turning it off is an owner-only fleet setting.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec.md

- [ ] A table test of blocked and allowed commands passes for POSIX, PowerShell and cmd
- [ ] A Claude Code Commander dispatched on the Mac is refused 'rm -rf ~' by the hook and the refusal is in the ledger
- [ ] The same on the PC for 'Remove-Item -Recurse -Force C:\'
- [ ] Ordinary commands (git, bun, rm of a Berth file) run untouched
- [ ] `bun run check` passes

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P15.SS3.SH1.T1.TG1 | Rules module with POSIX, PowerShell and cmd rule sets and the table test | Mac · Claude Code · Opus |
| P15.SS3.SH1.T1.TG2 | Claude Code hook install at dispatch and guard.refused records | Mac · Claude Code · Sonnet |
| P15.SS3.SH1.T1.TG3 | Codex hook config at dispatch | Mac · Claude Code · Sonnet |
| P15.SS3.SH1.T1.TG4 | PC proof with Windows commands in a throwaway Berth | PC · Claude Code · Sonnet |
| P15.SS3.SH1.T1.TG5 | Docs: what the guard blocks, the owner-only off switch | PC · Antigravity · Gemini Hydrogen |
