# 23: Pi Ship Class through OmniRoute

**Epic:** What reaches a Commander: messages, agent programs, models, skills, secrets. **Feature:** Pi Ship Class (review #5). **Sprint:** Pi on OmniRoute.

**Plan Task:** P18.SS2.SH1.T1

**What to build:** A SHIP_CLASSES entry for Pi; its route writes Pi's custom-provider file in the Berth with OmniRoute's OpenAI-compatible endpoint and the Task's OmniRoute key; runs as a TUI in herdr. Check Pi's current options and status reporting first.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec.md

- [ ] fleetctl dispatch --class pi on the Mac runs a small Task to done on an OmniRoute model
- [ ] No key appears in the Berth's committed files or the brief
- [ ] doctor lists Pi with its version
- [ ] Proved on the PC after the Mac
- [ ] `bun run check` passes

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P18.SS2.SH1.T1.TG1 | Read Pi's current CLI, provider file and status output; write the findings into the ticket | Mac · Antigravity · Gemini Neon |
| P18.SS2.SH1.T1.TG2 | Ship Class entry and provider-file route with tests | Mac · Claude Code · Sonnet |
| P18.SS2.SH1.T1.TG3 | Install Pi on the Mac and prove a dispatch to done | Mac · Claude Code · Sonnet |
| P18.SS2.SH1.T1.TG4 | PC install and proof | PC · Claude Code · Haiku |

## Findings (TG1, read from Pi 0.73.1, 2026-12-18)

- **Program:** npm `@mariozechner/pi-coding-agent`, binary `pi`. `pi --version` prints the bare version (`0.73.1`).
- **Interactive TUI:** `pi [options] [message]`; the message is the first prompt and Pi stays open. `--model <provider/id>` picks the model. No permission prompts, no folder-trust prompt and no sign-in of its own.
- **Provider file:** `models.json` in Pi's agent folder (default `~/.pi/agent`, moved with `PI_CODING_AGENT_DIR`). A provider takes `baseUrl`, `api` (`openai-completions`), `apiKey` and `models`; `apiKey` may be the **name of an environment variable**, so the file never holds a key.
- **Status:** Pi sends no OSC 7501 on its own. An extension in `<agent folder>/extensions/` that emits `state=idle` on `session_start`, `working` on `agent_start` and `done` on `agent_end` gives herdr-core the status (the route writes it).
- **Quiet start:** `PI_TELEMETRY=0` and `PI_SKIP_VERSION_CHECK=1` stop its two startup calls to pi.dev.
- **Built:** `pi` Ship Class (`src/adapters.ts`); the route writes `<Berth>/.fleet/pi-agent/models.json` and the status extension, sets `PI_CODING_AGENT_DIR` and the Task's own OmniRoute key in the environment (`FLEET_STARFLEET_KEY`); `/.fleet/` is already ignored in a Berth. Doctor prints Pi's version.
- **Proved on the PC (stand-in OpenAI server, no model):** `pi --list-models` shows `starfleet/local-coder`; `pi --model starfleet/local-coder -p` sent `POST /v1/chat/completions` with `Bearer <the env key>` and printed `idle`, `working`, `done` status reports in order.
- **Not yet proved:** the dispatch to done on the Mac against a real OmniRoute model, and the same on the PC.
