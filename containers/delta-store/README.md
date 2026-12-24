# Delta store

The master copy of FleetView's data, in Docker on the Mac. `fleetctl delta up` starts it and `fleetctl delta down` stops it; the volume is kept. How the sync works: [docs/design/delta-sync.md](../../docs/design/delta-sync.md).

- Image `oven/bun:1.4.2-alpine` (pinned), `restart: unless-stopped`, volume `fleet-delta-store_data`.
- The program is `src/delta-master-main.ts` and the three files it imports, carried inside fleetctl. `up` writes them to `<fleet home>/delta-store/server/`, mounted read-only. A changed program starts the container again.
- `tokens.json` beside it holds each machine's password as a SHA-256, written by `fleetctl delta join`. The master reads it again when it changes, so a join needs no restart.
- Port 4310: this Mac (its containers use `host.docker.internal`) and the Mac's Tailscale address. No other address. No TLS, as the owner decided for the live store (P26.SS1.SH1.T1.D1).
- It binds the Tailscale address, so after a Docker restart it needs the setting `containers/live-store/sysctl.compose.yaml` applies, as the live store does.
- `curl http://127.0.0.1:4310/health` on the Mac shows the change number, the entities held and the machines connected.
- `--name <name> --port <port>` on `up` and `down` runs a second one beside it with its own volume, for a proof.
