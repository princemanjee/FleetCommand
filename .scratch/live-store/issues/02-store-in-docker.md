# 02: Run the live store in Docker on the Mac: fleetctl livestore up, down and status

**Epic:** Live store: FleetView's pages read live values from one place. **Feature:** The live store on the Mac (decisions D1, D6, D9). **Sprint:** Run the store and let every machine reach it.

**Plan Task:** P26.SS1.SH1.T2

**What to build:** containers/live-store/ holds a compose file for a NATS server with JetStream (a pinned image, a named volume, restart unless-stopped, a config with one account and per-machine users, a TCP listener for feeds and a WebSocket listener for windows with no TLS (no_tls) bound to the Mac's Tailscale address only (owner, P26.SS1.SH1.T1.D1: "WebSocket without TLS on the Mac's Tailscale address only, a password per machine")). fleetctl livestore up starts it on the Mac only (refused on Windows and Linux with a plain reason), down stops it, status prints up/down, version, buckets and their key counts (--json too). Check the current NATS server image, config and JetStream KV interface with Context7 before writing any.

**Priority:** urgent

**Blocked by:** None (can start immediately)

**Status:** ready (D1-D10 answered by the owner 19 Dec)

**Spec:** .scratch/live-store/spec.md

- [ ] fleetctl livestore up on the Mac starts the container; status says up and lists no buckets yet
- [ ] Rebooting Docker Desktop brings it back by itself
- [ ] fleetctl livestore up on the PC refuses: Docker runs on the Mac only
- [ ] Tests use an in-process or temporary nats-server binary, never Docker
- [ ] `bun run check` passes

## Try it

1. On the Mac: fleetctl livestore up, then fleetctl livestore status: up, with the server version
2. docker ps shows the live-store container with restart policy unless-stopped
3. On the PC: fleetctl livestore up prints that it runs on the Mac only

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P26.SS1.SH1.T2.TG1 | Compose file and server config (JetStream on, account, per-machine users, TCP listener and the WebSocket listener on the Tailscale address without TLS, volume, restart) | Mac · Claude Code · Sonnet |
| P26.SS1.SH1.T2.TG2 | fleetctl livestore up/down/status with --json, Mac only, and their tests | Mac · Claude Code · Sonnet |
| P26.SS1.SH1.T2.TG3 | Docs: docs/development.md section and the operator guide | Mac · Antigravity · Gemini Hydrogen |
