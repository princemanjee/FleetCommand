#!/bin/sh
# FleetCommand: install the whole suite on a Mac in one line.
#
#   curl -fsSL https://cv.princerehman.com/FleetCommand/install.sh | sh
#
# From a saved copy:  sh install.sh [--dry-run] [--download | --clone]
# Through the pipe:   curl -fsSL .../install.sh | sh -s -- --dry-run
#
# It installs Herdr's app and core (through Herdr's own installers), git when missing, fleetctl
# and FleetView, and the agent programs Claude Code, Codex, OpenCode and Antigravity, then prints
# what is left to sign in to. It never signs in for you and never reads or stores a key.
#
# --dry-run   print every step and change nothing.
# --download  install the latest published release (Apple silicon only; no Bun needed).
# --clone     clone the repository and build it with Bun (for contributors).
# With neither, a Mac that already has the clone keeps it; otherwise the published release is
# downloaded when there is one, and the repository is cloned and built when there is none.
#
# Safe to run again: each step skips what is already there, and a second run brings fleetctl and
# FleetView up to date. A step that fails stops the install and says what to do.
set -eu

# Everything runs from main, called on the last line, so a download cut short runs nothing.
main() {
  repo=princemanjee/FleetCommand
  site=https://cv.princerehman.com/FleetCommand
  dir="$HOME/Documents/GitHub/FleetCommand"
  # The unpacked release (binary and UI package) stays here; fleetctl itself goes to ~/.local/bin.
  rel="$HOME/.local/share/fleetcommand/release"
  archive=fleetctl-macos-arm64.tar.gz
  # FLEET_INSTALL_ROOT stands in for "/" in the tests, so they never see this machine's programs.
  sysroot="${FLEET_INSTALL_ROOT:-}"
  path_before=$PATH
  PATH="$PATH:$HOME/.local/bin:$HOME/.bun/bin:$HOME/.opencode/bin:$sysroot/opt/homebrew/bin:$sysroot/usr/local/bin"
  export PATH

  dry=0
  mode=auto
  for arg in "$@"; do
    case "$arg" in
      --dry-run) dry=1 ;;
      --download) mode=download ;;
      --clone) mode=clone ;;
      -h | --help) usage; exit 0 ;;
      *) usage >&2; exit 2 ;;
    esac
  done

  n=0
  title=start
  work=
  trap 'if [ -n "$work" ]; then rm -rf "$work"; fi' EXIT

  if [ "$(uname -s)" != Darwin ]; then
    fail "This installer is for a Mac." \
      "On a PC, run in PowerShell: irm $site/install.ps1 | iex. Linux is not ready yet."
  fi
  if [ "$dry" = 1 ]; then say "DRY RUN: every step is printed and nothing is changed."; fi

  step "Herdr app"
  if have herdr-app || [ -d "$HOME/Applications/Herdr.app" ] ||
    [ -d "$sysroot/Applications/Herdr.app" ] || [ -d "$sysroot/Applications/FleetCommand.app" ]; then
    say "   Herdr app: already installed"
  else
    say "   Herdr app: installing with Herdr's own installer"
    piped sh https://releases.herdr.dev/app/install.sh ||
      fail "Herdr's app installer did not finish." \
        "Read its message above, then run this again. By hand: curl -fsSL https://releases.herdr.dev/app/install.sh | sh"
  fi

  step "Herdr core"
  if have herdr-core || have hc || [ -e "$HOME/.local/bin/herdr-core" ]; then
    say "   Herdr core: already installed"
  else
    say "   Herdr core: installing with Herdr's own installer"
    piped sh https://releases.herdr.dev/core/install.sh ||
      fail "Herdr's core installer did not finish." \
        "Read its message above, then run this again. By hand: curl -fsSL https://releases.herdr.dev/core/install.sh | sh"
  fi

  step "Git"
  # On a Mac /usr/bin/git is only a stub until the Command Line Tools are installed.
  if xcode-select -p >/dev/null 2>&1 && have git; then
    say "   git: already installed"
  else
    say "   git: missing; it comes with Apple's Command Line Tools"
    if [ "$dry" = 1 ]; then
      would "xcode-select --install"
    else
      xcode-select --install || true
      fail "Git is not installed yet." \
        "Finish the Command Line Tools install in the window that opened, then run this again."
    fi
  fi

  step "fleetctl and FleetView"
  gh_ok=0
  if have gh && gh auth status >/dev/null 2>&1; then gh_ok=1; fi
  tag=
  if [ "$mode" = auto ]; then
    if [ -d "$dir/.git" ]; then
      mode=clone
      say "   A clone is already at $dir, so it is kept and built."
    elif [ "$(uname -m)" != arm64 ]; then
      mode=clone
      say "   The published release is for Apple silicon only, so the repository is cloned and built."
    else
      tag=$(latest_release)
      if [ -n "$tag" ]; then
        mode=download
      else
        mode=clone
        say "   No release is published yet, so the repository is cloned and built."
      fi
    fi
  elif [ "$mode" = download ]; then
    if [ "$(uname -m)" != arm64 ]; then
      fail "The FleetCommand download is for Apple silicon only." \
        "Run this again with --clone to build it from source."
    fi
    tag=$(latest_release)
    if [ -z "$tag" ]; then
      fail "No FleetCommand release could be found." \
        "Run this again with --clone. If the repository is still private, sign in first: gh auth login"
    fi
  fi
  if [ "$mode" = download ]; then install_release; else install_clone; fi

  step "Agent programs"
  agent "Claude Code" claude bash https://claude.ai/install.sh
  agent "Codex" codex sh https://chatgpt.com/codex/install.sh CODEX_NON_INTERACTIVE=1
  agent "OpenCode" opencode bash https://opencode.ai/v2/install
  agent "Antigravity" agy bash https://antigravity.google/cli/install.sh

  step "Left for you: sign in (this installer never signs in and never stores a key)"
  say "   [ ] Herdr: open it once from your apps."
  say "   [ ] Claude Code: run 'claude' and sign in."
  say "   [ ] Codex: run 'codex' and sign in."
  say "   [ ] Antigravity: run 'agy' and sign in."
  say "   [ ] OpenCode: no sign-in for oMLX; run 'fleetctl route provider setup' on the machine that hosts it."
  say "   [ ] GitHub, so agents can push their branches: gh auth login, then gh auth setup-git."
  say "   [ ] To add this Mac to a fleet: switch on System Settings > General > Sharing > Remote Login,"
  say "       then on a machine already in the fleet run:"
  say "         hc machine add ${USER:-$(id -un)}@$(scutil --get LocalHostName 2>/dev/null || hostname).local --install"
  case ":$path_before:" in
    *":$HOME/.local/bin:"*) ;;
    *) say "   [ ] Add $HOME/.local/bin to your PATH to use fleetctl from a new terminal." ;;
  esac
  say ""
  if [ "$dry" = 1 ]; then
    say "DRY RUN finished: nothing was changed."
  else
    say "FleetCommand is installed. Run this again at any time to repair or upgrade it."
  fi
}

usage() {
  say "Usage: sh install.sh [--dry-run] [--download | --clone]"
  say "  --dry-run   print every step and change nothing"
  say "  --download  install the latest published release (Apple silicon only)"
  say "  --clone     clone the repository and build it with Bun"
}

say() { printf '%s\n' "$*"; }
have() { command -v "$1" >/dev/null 2>&1; }
would() { say "   would run: $*"; }

step() {
  n=$((n + 1))
  title=$1
  say ""
  say "== $n. $1"
}

# fail <what went wrong> <what to do>: stop the install, naming the step.
fail() {
  {
    say ""
    say "STOPPED at step $n ($title): $1"
    say "What to do: $2"
  } >&2
  exit 1
}

# run <command...>: run it, or in a dry run print it.
run() {
  if [ "$dry" = 1 ]; then would "$*"; else "$@"; fi
}

need_work() {
  if [ -z "$work" ]; then work=$(mktemp -d); fi
}

# piped <shell> <url> [NAME=value]: what `curl -fsSL <url> | <shell>` does, but downloaded whole
# first, so a failed download is seen and a half script never runs. The installer it runs reads
# nothing from this script's own input.
piped() {
  if [ "$dry" = 1 ]; then
    would "curl -fsSL $2 | ${3:+$3 }$1"
    return 0
  fi
  need_work
  curl -fsSL "$2" -o "$work/installer" || return 1
  if [ -n "${3:-}" ]; then
    env "$3" "$1" "$work/installer" </dev/null
  else
    "$1" "$work/installer" </dev/null
  fi
}

# agent <name> <program> <shell> <url> [NAME=value]: install one agent program unless it is there.
agent() {
  if have "$2"; then
    say "   $1 ($2): already installed"
    return 0
  fi
  say "   $1 ($2): installing with its own installer"
  piped "$3" "$4" "${5:-}" ||
    fail "$1 did not install." \
      "Read its message above, then run this again. By hand: curl -fsSL $4 | $3"
}

# The newest published release's tag, or nothing. Read-only, so a dry run asks too. A signed-in
# GitHub CLI is used when there is one (the repository is private for now); otherwise it asks
# GitHub without signing in, which works once the repository is public.
latest_release() {
  if [ "$gh_ok" = 1 ]; then
    gh release list --repo "$repo" --exclude-drafts --limit 1 --json tagName --jq '.[0].tagName' 2>/dev/null || true
  else
    curl -fsSL "https://api.github.com/repos/$repo/releases?per_page=1" 2>/dev/null |
      sed -n 's/.*"tag_name": *"\([^"]*\)".*/\1/p' | sed -n 1p || true
  fi
}

install_release() {
  say "   Release $tag is published, so it is downloaded (no Bun needed)."
  if [ -x "$rel/fleetctl-macos-arm64" ] &&
    [ "$("$rel/fleetctl-macos-arm64" --version 2>/dev/null | cut -d' ' -f1)" = "${tag#v}" ]; then
    say "   $archive ($tag): already downloaded"
  elif [ "$dry" = 1 ]; then
    if [ "$gh_ok" = 1 ]; then
      would "gh release download $tag --repo $repo --pattern $archive --pattern SHA256SUMS"
    else
      would "curl -fsSL https://github.com/$repo/releases/download/$tag/$archive (and SHA256SUMS)"
    fi
    would "shasum -a 256 -c (the download against SHA256SUMS)"
    would "tar -xzf $archive -C $rel"
  else
    need_work
    mkdir -p "$work/release"
    if [ "$gh_ok" = 1 ]; then
      gh release download "$tag" --repo "$repo" --pattern "$archive" --pattern SHA256SUMS --dir "$work/release" ||
        fail "Could not download $archive ($tag)." "Check the network and run this again."
    else
      base="https://github.com/$repo/releases/download/$tag"
      { curl -fsSL "$base/$archive" -o "$work/release/$archive" &&
        curl -fsSL "$base/SHA256SUMS" -o "$work/release/SHA256SUMS"; } ||
        fail "Could not download $archive ($tag)." "Check the network and run this again."
    fi
    sum=$(grep -F "  $archive" "$work/release/SHA256SUMS" || true)
    { [ -n "$sum" ] && (cd "$work/release" && say "$sum" | shasum -a 256 -c - >/dev/null); } ||
      fail "The download of $archive ($tag) does not match its checksum; nothing was installed." \
        "Run this again; if it happens twice, tell the maintainer."
    rm -rf "$rel"
    mkdir -p "$rel"
    tar -xzf "$work/release/$archive" -C "$rel"
    # An archive packed on Windows may lose the executable bit; set it before running the binary.
    chmod +x "$rel/fleetctl-macos-arm64"
  fi
  run mkdir -p "$HOME/.local/bin"
  run "$rel/fleetctl-macos-arm64" upgrade --to "$HOME/.local/bin/fleetctl" ||
    fail "fleetctl's own upgrade step failed." "Read its message above, then run this again."
  if [ "$dry" = 0 ]; then say "   fleetctl $("$HOME/.local/bin/fleetctl" --version)"; fi
}

install_clone() {
  if have bun; then
    say "   bun: already installed"
  else
    say "   bun: missing; installing it to build the clone"
    piped bash https://bun.sh/install ||
      fail "Bun did not install." \
        "Read its message above, then run this again. By hand: curl -fsSL https://bun.sh/install | bash"
  fi
  if [ -d "$dir/.git" ]; then
    run git -C "$dir" pull --ff-only ||
      fail "The clone at $dir could not be brought up to date." \
        "Commit or set aside the changes there (git -C $dir status), then run this again."
  else
    run mkdir -p "$(dirname "$dir")"
    run git clone "https://github.com/$repo.git" "$dir" ||
      fail "The repository could not be cloned." \
        "It is private for now: sign in to GitHub (gh auth login, then gh auth setup-git) and run this again."
  fi
  if [ "$dry" = 1 ]; then
    would "(cd $dir && bun install && bun run upgrade)"
  else
    (cd "$dir" && bun install && bun run upgrade) ||
      fail "Building FleetCommand from the clone failed." "Read the message above, then run this again."
    say "   fleetctl $(fleetctl --version)"
  fi
}

main "$@"
