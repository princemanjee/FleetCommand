# Live store

One NATS server with JetStream, in Docker on the Mac. `fleetctl livestore up` starts it, `down` stops it, `status` reads it.

- Image `nats:2.15.4-alpine` (pinned), named volume `live-store-data`, `restart: unless-stopped`, so Docker Desktop brings it back after a reboot.
- `nats.conf`: one account (`FLEET`), users `mac` and `pc`. Passwords come from the environment.
- `fleetctl livestore up` makes the two passwords on first use and keeps them in the OS secret store as `livestore-mac` and `livestore-pc`. Nothing secret is written to a file.
- TCP `4222` (feeds): this Mac and the Mac's Tailscale address. WebSocket `8080` (windows, no TLS, owner decision P26.SS1.SH1.T1.D1): the Tailscale address only. Monitoring `8222`: this Mac only.
- Runs on the Mac only; Windows and Linux refuse.
