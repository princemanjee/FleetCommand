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
`create` uses the durable compose files, copies the saved writable-layer files in before
any container starts, and `start` brings back only the containers that were running,
with `--no-recreate`.

From then on, manage the compose projects with the durable files:
`docker compose -p <project> -f compose/<project>/compose.yaml ...`.
