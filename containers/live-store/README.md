# Live store

One NATS server with JetStream, in Docker on the Mac. `fleetctl livestore up` starts it, `down` stops it, `status` reads it.

- Image `nats:2.15.4-alpine` (pinned), named volume `live-store-data`, `restart: unless-stopped`, so Docker Desktop brings it back after a reboot.
- `nats.conf`: one account (`FLEET`). Its users come from `users/users.conf` (a folder `fleetctl livestore up` mounts from `<fleet home>/live-store/users/`), which holds bcrypt hashes only.
- **Joining** (P26.SS1.SH1.T3): `fleetctl livestore join` on any machine makes that machine's two users. It makes two passwords on that machine, keeps them in `fleetctl secret` there as `livestore-feed` and `livestore-window`, and sends the Mac only their bcrypt hashes (`fleetctl --fleet <mac sector> livestore grant ...`, the sector is `macos` or `--hub <sector>`). The Mac writes `users.conf` and tells the running server to re-read it (`docker kill --signal=HUP`), so no restart is needed. The join then checks, over the Mac's Tailscale address, that the feed user writes and reads its own key over TCP and the window user reads it over the WebSocket, and that the store refuses a write under another machine's name and any write by the window user.
- `<machine>-feed` may publish only `$KV.<bucket>.<machine>.>` (keys under its own name), make a bucket and read; `<machine>-window` may only read and watch. See `src/livestore-users.ts`.
- `fleetctl doctor` prints `live store: joined, reachable, lag N s`; `fleetctl status --json` carries `livestore { up, machines: { <name>: { joined, lagSeconds } } }`. Lag is the age of the machine's last own put (`<machine>._.machine` once its watcher feeds, until then the join check).
- Test: `bun test test/livestore-join.test.ts`; `FLEET_LIVESTORE_TEST_DOCKER=1` also runs it against a throwaway container (never the live store).
- TCP `4222` (feeds): this Mac and the Mac's Tailscale address. WebSocket `8080` (windows, no TLS, owner decision P26.SS1.SH1.T1.D1): the Tailscale address only. Monitoring `8222`: this Mac only.
- Runs on the Mac only; Windows and Linux refuse.
