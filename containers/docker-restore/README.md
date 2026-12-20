# Docker Desktop backup and restore (Mac)

Scripts that back up everything in Docker Desktop on the Mac and bring it back on a fresh
disk, so the Docker disk can be replaced (for example to cap it at 150 GB) without losing
a container, image, volume or database row.

The working copy lives in `~/Library/Application Support/FleetCommand/docker-restore/`
(mode 700, because the recorded inspects and `run/<name>.env` files hold container
environment, secrets included). These are the same scripts, kept in the repo without any
recorded data.

## Layout of the working folder

| Path | What it holds |
|---|---|
| `inspect/` | `docker inspect` of every container, network, volume and image, the image list, `ps-before.txt`, `df-before.txt` |
| `run/<name>.sh` | exact `docker create` line for each container, built from its inspect by `gen-run.py`; env in `<name>.env` (mode 600), labels in `<name>.labels` |
| `compose/<project>/compose.yaml` | durable compose file per compose project, built from the inspects by `gen-compose.py`; env read raw from `../../run/<name>.env`, so no secret is in a compose file |
| `images/` | `docker save` archive per image, `map.tsv` (reference, image ID, file) |
| `volumes/` | tar of every volume |
| `rwlayers/` | files from a container's writable layer that are not in a volume (`capture-rw.py`) |
| `pgdump/` | `pg_dumpall` of the Gambit and APEX databases |
| `logs/` | check output: image hashes, volume entry and byte counts, row counts before and after |

## Back up

1. Record inspects (see the table above), then `gen-run.py <dir>` and `gen-compose.py <dir>`.
2. `rowcounts.sh <db-container>` for each database; keep the output.
3. `docker save` each image listed in `images/map.tsv`; `verify-images.py <dir>` checks every blob hash and every manifest layer.
4. Stop the containers, then `capture-rw.py <container> rwlayers/<container>.tar` for each container that keeps state outside a volume, and `backup-volumes.sh` (checks entry count and byte total per volume).

## Restore

`restore.sh images`, `restore.sh volumes`, `restore.sh create`, `restore.sh start` (or `restore.sh all`).
`create` first makes every recorded network with its old subnet and labels (one project can
join another's network), uses the durable compose files, copies the saved writable-layer
files in before any container starts, and `start` brings back only the containers that were
running, with `--no-recreate`. `compare-inspect.py <dir>` then checks each new container
against its recorded inspect, field by field.

From then on, manage the compose projects with the durable files:
`docker compose -p <project> -f compose/<project>/compose.yaml ...`.

## Things learned on the Mac (20 Dec 2026)

- **Writable layers hold real state.** `gambit-supabase-db-1` and `apex-supabase-db-1` keep
  `/etc/postgresql-custom/pgsodium_root.key` outside their volume; `fc-ubuntu-x64` keeps its
  whole `/home/fleet` (no home volume); hindsight and open-webui1 keep installed files.
  `capture-rw.py` saves them and skips mount targets, so a copy-back never writes through a
  bind mount into a host file. Unix sockets cannot be archived and are made again at run time.
- **Home volumes hold hard links and sockets** (the bun cache). The volume checks count
  bytes once per inode and leave sockets out.
- **Saving an untagged image by ID drops its name.** The Portainer extension image is
  referenced as `portainer/portainer-docker-extension@sha256:...`; after loading, tag it
  `portainer/portainer-docker-extension:2.45.6` so that reference resolves.
- **Docker Desktop makes extension backends only at install time.** On a fresh disk, start
  them again: Portainer from Docker Desktop's own
  `extensions/portainer_portainer-docker-extension/vm/docker-compose.yml`, Harpoon from
  `extensions/harpoon-ext.compose.yaml` here (its compose file lives inside its image).
- **Binding a specific host address.** On the fresh VM, `net.ipv4.ip_nonlocal_bind` is 0, so
  `fleet-live-store` (bound to the Tailscale address) fails to start with "cannot assign
  requested address", and Docker Desktop's API proxy rewrites such a binding to
  `127.0.0.1:<random>` when the container is created. The working path: create it through
  the raw engine socket (`DOCKER_HOST=unix://~/Library/Containers/com.docker.docker/Data/docker.raw.sock`)
  and set the sysctl in the VM before starting it:
  `docker run --rm --privileged --pid=host --network none --entrypoint nsenter <any local image> -t 1 -n sysctl -w net.ipv4.ip_nonlocal_bind=1`.
  The sysctl does not survive a Docker Desktop restart.
- **A FleetCommand keeper reopens Docker Desktop** (`local.fleetcommand.svc.docker-desktop`,
  every 60 s). Pause it with `launchctl bootout` while the disk is swapped and load it again
  with `launchctl bootstrap` afterwards.
- **After a Docker Desktop start, port forwards and host.docker.internal can take a few
  minutes to answer.** Wait before calling a check failed.
