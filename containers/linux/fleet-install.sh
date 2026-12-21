#!/bin/sh
# FleetCommand in a Linux container, installed the way a Linux user installs it
# (containers/linux/README.md). Runs as the `fleet` user.
#
#   fleet-install                 catch up now: install the Mac's main if it is not installed yet
#   fleet-install --watch <secs>  catch up now, then again every <secs> seconds (the entrypoint)
#
# The installer is the published one: scripts/install.sh from the Mac's main, run as the
# installation manual's Linux line runs it but with --clone: a published Linux release would
# otherwise be downloaded, and these machines run the test suite from the clone (T98). It clones the repository into
# ~/Documents/GitHub/FleetCommand (from the Mac's repository, mounted read-only, since nothing signs
# in to GitHub here), builds fleetctl and installs it to ~/.local/bin, with Herdr's app and core and
# the agent programs. Running it again pulls the clone and builds again, so when the Mac's main moves
# (FleetCommand lands) the next catch-up installs the new commit. Only one install runs at a time;
# a second one waits for it.
set -u

src="${FLEET_SOURCE_REPO:-/srv/fleetcommand.git}"
# What is installed is the ref refs/fleet/main of the mounted repository, which the Mac's watcher keeps at origin's
# main (task P10.SS1.SH1.T216). Never the Mac checkout's local main, and never the branch checked out there.
ref="${FLEET_SOURCE_REF:-refs/fleet/main}"
branch=main
dir="$HOME/Documents/GitHub/FleetCommand"
state="${FLEET_INSTALL_STATE:-$HOME/.local/state/fleetcommand}"
lock="$state/install.lock"
mkdir -p "$state"

say() { printf '%s\n' "$*"; }
now() { date -u +%Y-%m-%dT%H:%M:%SZ; }
short() { printf '%s' "$1" | cut -c1-7; }

# The commit to install: refs/fleet/main, as the mounted repository has it now.
target() { git -C "$src" rev-parse --verify -q "$ref^{commit}"; }

up_to_date() {
  [ "$(cat "$state/installed-commit" 2>/dev/null)" = "$1" ] && [ -x "$HOME/.local/bin/fleetctl" ]
}

# Take the lock, waiting for an install already running; a lock whose process is gone is taken over.
take_lock() {
  waited=0
  while ! mkdir "$lock" 2>/dev/null; do
    pid=$(cat "$lock/pid" 2>/dev/null || true)
    if [ -n "$pid" ] && ! kill -0 "$pid" 2>/dev/null; then
      rm -rf "$lock"
      continue
    fi
    if [ "$waited" -ge 3600 ]; then
      say "fleet-install: another install has held $lock for an hour; giving up"
      return 1
    fi
    sleep 2
    waited=$((waited + 2))
  done
  echo $$ >"$lock/pid"
}

# The clone here is only ever a copy of the Mac's main. When its HEAD is not part of the Mac's main (the Mac's main
# was rewritten, or something committed in the clone), the installer's fast-forward pull fails every time and this
# container stays on its old fleetctl (task P10.SS1.SH1.T107: all six stayed on 0.7.3 from 8 Dec). What the clone
# had, its uncommitted changes included, is kept on a branch fleet-install/kept-<time>, and its main is set to the
# Mac's main ($1).
#
# The clone follows the ref, not whatever branch the mounted repository has checked out (its HEAD): the installer's
# `git clone` and `git pull --ff-only` would otherwise take that branch (fc-kali sat on feat/kali-desktop). So the
# keeper makes the clone itself (no checkout), points its `main` at the ref, and puts the clone on `main` at $1.
realign() {
  if [ ! -d "$dir/.git" ]; then
    mkdir -p "$(dirname "$dir")" &&
      git clone -q --no-checkout "$src" "$dir" 2>/dev/null || return 0
  fi
  git -C "$dir" config remote.origin.fetch "+$ref:refs/remotes/origin/$branch"
  git -C "$dir" config "branch.$branch.remote" origin
  git -C "$dir" config "branch.$branch.merge" "$ref"
  git -C "$dir" fetch -q origin "+$ref:refs/remotes/origin/$branch" 2>/dev/null || return 0
  head=$(git -C "$dir" rev-parse -q --verify HEAD 2>/dev/null) || head=
  if [ -z "$head" ]; then
    # A clone with nothing checked out yet.
    git -C "$dir" checkout -q -f -B "$branch" "$1" 2>/dev/null && git -C "$dir" branch -q -u "origin/$branch" "$branch" 2>/dev/null
    return 0
  fi
  on=$(git -C "$dir" symbolic-ref -q --short HEAD 2>/dev/null || true)
  if [ "$on" = "$branch" ] && git -C "$dir" merge-base --is-ancestor "$head" "$1" 2>/dev/null; then
    return 0
  fi
  keep="fleet-install/kept-$(date -u +%Y%m%d%H%M%S)"
  git -C "$dir" checkout -q -B "$keep" &&
    git -C "$dir" -c user.name=fleet-install -c user.email=fleet-install@localhost \
      commit -q -a --no-verify -m "fleet-install: what the clone had before it was set to the Mac's $branch" >/dev/null 2>&1
  if git -C "$dir" checkout -q -f -B "$branch" "$1" && git -C "$dir" branch -q -u "origin/$branch" "$branch" 2>/dev/null; then
    say "fleet-install: $(now) the clone was not part of the Mac's $branch; kept it on $keep and set $branch to $(short "$1")"
  else
    say "fleet-install: $(now) PROBLEM: the clone is not part of the Mac's $branch and could not be set to it"
  fi
}

# Install the Mac's main unless it is installed already. $1 = "quiet" says nothing when up to date.
once() {
  want=$(target) || {
    say "fleet-install: PROBLEM: no $ref in $src (is the Mac's repository mounted, and is its watcher running?)"
    return 1
  }
  if up_to_date "$want"; then
    [ "${1:-}" = quiet ] || say "fleet-install: up to date at $(short "$want") (the Mac's $branch)"
    return 0
  fi
  take_lock || return 1
  # Another install may have finished it while this one waited.
  want=$(target)
  if up_to_date "$want"; then
    rm -rf "$lock"
    [ "${1:-}" = quiet ] || say "fleet-install: up to date at $(short "$want") (the Mac's $branch)"
    return 0
  fi
  say "fleet-install: $(now) installing $(short "$want") from $ref (the Mac's $branch) with its scripts/install.sh"
  realign "$want"
  installer=$(mktemp)
  log="$state/last-install.log"
  code=0
  git -C "$src" show "$want:scripts/install.sh" >"$installer" || code=$?
  if [ "$code" = 0 ]; then
    FLEET_INSTALL_REPO_URL="$src" sh "$installer" --clone </dev/null >"$log" 2>&1 || code=$?
  fi
  rm -f "$installer"
  if [ "$code" = 0 ]; then
    have=$(git -C "$dir" rev-parse HEAD 2>/dev/null || true)
    printf '%s\n' "$have" >"$state/installed-commit"
    # The clone's old place, kept as a link so `~/FleetCommand` still reaches it.
    [ -e "$HOME/FleetCommand" ] || [ -L "$HOME/FleetCommand" ] || ln -s "$dir" "$HOME/FleetCommand"
    say "fleet-install: $(now) installed $(short "$have"): $("$HOME/.local/bin/fleetctl" --version 2>&1)"
  else
    say "fleet-install: $(now) FAILED (exit $code); the installer's output is in $log:"
    tail -n 15 "$log" 2>/dev/null | sed 's/^/  /'
  fi
  printf '%s %s %s\n' "$(now)" "$(short "$want")" "$([ "$code" = 0 ] && echo installed || echo "failed $code")" >>"$state/history"
  rm -rf "$lock"
  return "$code"
}

case "${1:-}" in
  --watch)
    every="${2:-300}"
    while :; do
      once quiet || true
      sleep "$every"
    done
    ;;
  "") once ;;
  *)
    say "Usage: fleet-install [--watch <seconds>]" >&2
    exit 2
    ;;
esac
