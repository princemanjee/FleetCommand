#!/bin/sh
# FleetCommand: install the whole suite on a Mac or a Linux machine in one line.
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
# --download  install the latest published release (Apple silicon and Intel Macs, and Linux on x86_64 or
#             arm64; no Bun needed).
# --clone     clone the repository and build it with Bun (for contributors).
# With neither, a machine that already has the clone keeps it; otherwise the published release is
# downloaded when there is one for this machine, and the repository is cloned and built when there
# is none.
#
# On Linux (apt-get, dnf or pacman) the steps are the same. It also installs, through the system's
# package manager and with sudo, the base tools the other installers need (git, tar, unzip, bash)
# and the desktop libraries the Herdr app needs. The Linux release (x64 or arm64, picked from
# `uname -m`) is downloaded when the latest release carries it (from 0.10.2).
#
# Safe to run again: each step skips what is already there, and a second run brings fleetctl and
# FleetView up to date. A step that fails stops the install and says what to do; a clone or a
# download this run made and could not finish is taken away again.
set -eu

# Everything runs from main, called on the last line, so a download cut short runs nothing.
main() {
  repo=princemanjee/FleetCommand
  site=https://cv.princerehman.com/FleetCommand
  dir="$HOME/Documents/GitHub/FleetCommand"
  # The unpacked release (binary and UI package) stays here; fleetctl itself goes to ~/.local/bin.
  rel="$HOME/.local/share/fleetcommand/release"
  # The release archive for this machine is picked once the system is known (release_archive).
  archive=
  # FLEET_INSTALL_ROOT stands in for "/" in the tests, so they never see this machine's programs.
  sysroot="${FLEET_INSTALL_ROOT:-}"
  # FLEET_INSTALL_REPO_URL clones from elsewhere (a mirror, or a local copy in a test container).
  repo_url="${FLEET_INSTALL_REPO_URL:-https://github.com/$repo.git}"
  # FLEET_INSTALL_RELEASE_URL downloads the release from a folder (a URL, file:// too) holding the
  # archive and SHA256SUMS, as tag FLEET_INSTALL_RELEASE_TAG, instead of asking GitHub: for
  # proving a staged release before it is published.
  release_url="${FLEET_INSTALL_RELEASE_URL:-}"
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
  # What this run put there for FleetCommand and has not finished; empty once it is installed.
  made_dir=
  made_rel=
  made_bin=
  trap 'if [ -n "$work" ]; then rm -rf "$work"; fi; undo_half_made' EXIT
  # A signal (an ssh session that ends) goes through the same clean-up.
  trap 'exit 129' HUP
  trap 'exit 130' INT
  trap 'exit 141' PIPE
  trap 'exit 143' TERM

  case "$(uname -s)" in
    Darwin) os=mac ;;
    Linux) os=linux ;;
    *) fail "This installer is for a Mac or a Linux machine." \
      "On a PC, run in PowerShell: irm $site/install.ps1 | iex" ;;
  esac
  if [ "$dry" = 1 ]; then say "DRY RUN: every step is printed and nothing is changed."; fi
  if [ "$os" = linux ]; then
    linux_setup
    # Herdr's installers need tar, so on Linux the base tools come first.
    step "Git and base tools"
    base_tools
  fi

  step "Herdr app"
  if [ "$os" = linux ]; then desktop_libraries; fi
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

  if [ "$os" = mac ]; then
    # On Linux, git came with the base tools in step 1.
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
  fi

  step "fleetctl and FleetView"
  gh_ok=0
  if have gh && gh auth status >/dev/null 2>&1; then gh_ok=1; fi
  tag=
  release_archive
  if [ "$mode" = auto ]; then
    if [ -d "$dir/.git" ]; then
      mode=clone
      say "   A clone is already at $dir, so it is kept and built."
    elif [ -z "$archive" ]; then
      mode=clone
      if [ "$os" = mac ]; then
        say "   No release is built for this Mac ($(uname -m)), so the repository is cloned and built."
      else
        say "   No release is built for this machine ($(uname -m)), so the repository is cloned and built."
      fi
    else
      tag=$(latest_release)
      if [ -z "$tag" ]; then
        mode=clone
        say "   No release is published yet, so the repository is cloned and built."
      elif release_has "$tag"; then
        mode=download
      else
        mode=clone
        say "   Release $tag has no $archive, so the repository is cloned and built."
      fi
    fi
  elif [ "$mode" = download ]; then
    if [ -z "$archive" ]; then
      if [ "$os" = mac ]; then
        fail "No FleetCommand download is built for this Mac ($(uname -m)); Mac releases are for arm64 and x86_64." \
          "Run this again with --clone to build it from source."
      fi
      fail "No FleetCommand download is built for this machine ($(uname -m)); Linux releases are for x86_64 and arm64." \
        "Run this again with --clone to build it from source."
    fi
    tag=$(latest_release)
    if [ -z "$tag" ]; then
      fail "No FleetCommand release could be found." \
        "Run this again with --clone. If the repository is still private, sign in first: gh auth login"
    fi
    if ! release_has "$tag"; then
      fail "Release $tag has no $archive (it is older than this machine's build)." \
        "Run this again with --clone to build it from source."
    fi
  fi
  herdr_app_check
  if [ "$dry" = 0 ] && ! have fleetctl && [ ! -e "$HOME/.local/bin/fleetctl" ]; then
    made_bin="$HOME/.local/bin/fleetctl"
  fi
  if [ "$mode" = download ]; then install_release; else install_clone; fi
  # FleetCommand is in: a later step that fails leaves it there.
  made_dir=
  made_rel=
  made_bin=

  step "Agent programs"
  agent "Claude Code" claude bash https://claude.ai/install.sh
  agent "Codex" codex sh https://chatgpt.com/codex/install.sh CODEX_NON_INTERACTIVE=1
  agent "OpenCode" opencode bash https://opencode.ai/v2/install
  agent "Antigravity" agy bash https://antigravity.google/cli/install.sh

  step "Left for you: sign in (this installer never signs in and never stores a key)"
  if [ "$os" = linux ]; then
    say "   [ ] Herdr: open it once from your apps (it needs a desktop: X11 or Xwayland)."
  else
    say "   [ ] Herdr: open it once from your apps."
  fi
  say "   [ ] Claude Code: run 'claude' and sign in."
  say "   [ ] Codex: run 'codex' and sign in."
  say "   [ ] Antigravity: run 'agy' and sign in."
  say "   [ ] OpenCode: no sign-in for oMLX; run 'fleetctl route provider setup' on the machine that hosts it."
  say "   [ ] GitHub, so agents can push their branches: gh auth login, then gh auth setup-git."
  if [ "$os" = linux ]; then
    say "   [ ] To add this machine to a fleet: make sure its SSH server is running"
    say "       (for example: sudo systemctl enable --now ssh, or sshd on Fedora, Rocky and Arch),"
    say "       then on a machine already in the fleet run:"
    say "         hc machine add ${USER:-$(id -un)}@$(uname -n) --install"
    say "   [ ] To keep agents running after you log out (systemd): sudo loginctl enable-linger ${USER:-$(id -un)}"
  else
    say "   [ ] To add this Mac to a fleet: switch on System Settings > General > Sharing > Remote Login,"
    say "       then on a machine already in the fleet run:"
    say "         hc machine add ${USER:-$(id -un)}@$(scutil --get LocalHostName 2>/dev/null || hostname).local --install"
  fi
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
  say "  --download  install the latest published release (a Mac, or Linux x86_64 or arm64)"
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

# Take away the clone, the unpacked release and the fleetctl this run made when the install stops
# before they work, so no half-made copy is left. What was there before the run is never touched.
undo_half_made() {
  for made in "$made_dir" "$made_rel" "$made_bin"; do
    if [ -n "$made" ] && [ -e "$made" ]; then
      if rm -rf "$made"; then
        say "Removed the half-made copy: $made" >&2 || true
      else
        say "Could not remove the half-made copy: $made" >&2 || true
      fi
    fi
  done
}

# absent <folder>: true when there is no such folder, or it is empty.
absent() { [ ! -e "$1" ] || { [ -d "$1" ] && [ -z "$(ls -A "$1")" ]; }; }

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
  if [ -n "$release_url" ]; then
    say "${FLEET_INSTALL_RELEASE_TAG:-local}"
  elif [ "$gh_ok" = 1 ]; then
    gh release list --repo "$repo" --exclude-drafts --limit 1 --json tagName --jq '.[0].tagName' 2>/dev/null || true
  else
    curl -fsSL "https://api.github.com/repos/$repo/releases?per_page=1" 2>/dev/null |
      sed -n 's/.*"tag_name": *"\([^"]*\)".*/\1/p' | sed -n 1p || true
  fi
}

# The archive for this machine, or nothing when no release is built for it: on a Mac the one for
# Apple silicon or Intel, and on Linux the one `uname -m` names (linuxTargetFor in scripts/release-targets.ts).
release_archive() {
  case "$os:$(uname -m)" in
    mac:arm64) archive=fleetctl-macos-arm64.tar.gz ;;
    mac:x86_64) archive=fleetctl-macos-x64.tar.gz ;;
    linux:x86_64 | linux:amd64) archive=fleetctl-linux-x64.tar.gz ;;
    linux:aarch64 | linux:arm64) archive=fleetctl-linux-arm64.tar.gz ;;
    *) archive= ;;
  esac
  binary=${archive%.tar.gz}
}

# release_has <tag>: true when that release carries this machine's archive. Every release has the
# Apple silicon one; the others came later, so for them the release's files are asked for
# (read-only).
release_has() {
  if [ "$archive" = fleetctl-macos-arm64.tar.gz ] || [ -n "$release_url" ]; then return 0; fi
  if [ "$gh_ok" = 1 ]; then
    gh release view "$1" --repo "$repo" --json assets --jq '.assets[].name' 2>/dev/null |
      grep -qx "$archive"
  else
    curl -fsSL "https://api.github.com/repos/$repo/releases/tags/$1" 2>/dev/null |
      grep -q "\"name\": *\"$archive\""
  fi
}

# check_sum: check the archive in the current folder against SHA256SUMS, with shasum (a Mac) or
# sha256sum (Linux).
check_sum() {
  sum=$(grep -F "  $archive" SHA256SUMS || true)
  [ -n "$sum" ] || return 1
  if have shasum; then
    say "$sum" | shasum -a 256 -c - >/dev/null
  else
    say "$sum" | sha256sum -c - >/dev/null
  fi
}

# FleetView runs in the Herdr app, and fleetctl's upgrade installs it there; with no app it would
# place fleetctl and skip FleetView. So before that step the app must be where fleetctl looks for
# it (findHerdrApp in src/install.ts), and if it is not, the install stops and says what to install.
herdr_app_check() {
  if [ "$dry" = 1 ] || have herdr-app || [ -x "$HOME/.local/bin/herdr-app" ] ||
    [ -x "$HOME/Applications/Herdr.app/Contents/MacOS/Herdr" ] ||
    [ -x "$sysroot/Applications/Herdr.app/Contents/MacOS/Herdr" ] ||
    [ -x "$sysroot/Applications/herdr-app.app/Contents/MacOS/herdr-app" ]; then
    return 0
  fi
  if [ "$os" = linux ]; then
    fail "The Herdr app (herdr-app) is not on this machine, so FleetView cannot be installed." \
      "Install it with: curl -fsSL https://releases.herdr.dev/app/install.sh | sh (it puts herdr-app in ~/.local/bin and needs the desktop libraries step 2 installs), then run this again."
  fi
  fail "The Herdr app is not on this Mac, so FleetView cannot be installed." \
    "Install it with: curl -fsSL https://releases.herdr.dev/app/install.sh | sh, then run this again."
}

install_release() {
  say "   Release $tag is published, so it is downloaded (no Bun needed)."
  if [ -x "$rel/$binary" ] &&
    [ "$("$rel/$binary" --version 2>/dev/null | cut -d' ' -f1)" = "${tag#v}" ]; then
    say "   $archive ($tag): already downloaded"
  elif [ "$dry" = 1 ]; then
    if [ -n "$release_url" ]; then
      would "curl -fsSL $release_url/$archive (and SHA256SUMS)"
    elif [ "$gh_ok" = 1 ]; then
      would "gh release download $tag --repo $repo --pattern $archive --pattern SHA256SUMS"
    else
      would "curl -fsSL https://github.com/$repo/releases/download/$tag/$archive (and SHA256SUMS)"
    fi
    if [ "$os" = mac ]; then
      would "shasum -a 256 -c (the download against SHA256SUMS)"
    else
      would "sha256sum -c (the download against SHA256SUMS)"
    fi
    would "tar -xzf $archive -C $rel"
  else
    need_work
    mkdir -p "$work/release"
    if [ -n "$release_url" ]; then
      { curl -fsSL "$release_url/$archive" -o "$work/release/$archive" &&
        curl -fsSL "$release_url/SHA256SUMS" -o "$work/release/SHA256SUMS"; } ||
        fail "Could not download $archive from $release_url." "Check that folder and run this again."
    elif [ "$gh_ok" = 1 ]; then
      gh release download "$tag" --repo "$repo" --pattern "$archive" --pattern SHA256SUMS --dir "$work/release" ||
        fail "Could not download $archive ($tag)." "Check the network and run this again."
    else
      base="https://github.com/$repo/releases/download/$tag"
      { curl -fsSL "$base/$archive" -o "$work/release/$archive" &&
        curl -fsSL "$base/SHA256SUMS" -o "$work/release/SHA256SUMS"; } ||
        fail "Could not download $archive ($tag)." "Check the network and run this again."
    fi
    (cd "$work/release" && check_sum) ||
      fail "The download of $archive ($tag) does not match its checksum; nothing was installed." \
        "Run this again; if it happens twice, tell the maintainer."
    if absent "$rel"; then made_rel=$rel; fi
    rm -rf "$rel"
    mkdir -p "$rel"
    tar -xzf "$work/release/$archive" -C "$rel"
    # An archive packed on Windows may lose the executable bit; set it before running the binary.
    chmod +x "$rel/$binary"
  fi
  run mkdir -p "$HOME/.local/bin"
  run "$rel/$binary" upgrade --to "$HOME/.local/bin/fleetctl" ||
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
    if [ "$dry" = 0 ] && absent "$dir"; then made_dir=$dir; fi
    run git clone "$repo_url" "$dir" ||
      fail "The repository could not be cloned." \
        "It is private for now: sign in to GitHub (gh auth login, then gh auth setup-git) and run this again."
  fi
  # With no fleetctl yet, `bun run upgrade` has nothing to replace, so it is told where to put it.
  up=
  if ! have fleetctl; then
    up=" -- --to $HOME/.local/bin/fleetctl"
    run mkdir -p "$HOME/.local/bin"
  fi
  if [ "$dry" = 1 ]; then
    would "(cd $dir && bun install && bun run upgrade$up)"
  else
    # $up is split on purpose: it is empty or the three words "-- --to <path>".
    # shellcheck disable=SC2086
    (cd "$dir" && bun install && bun run upgrade $up) ||
      fail "Building FleetCommand from the clone failed." "Read the message above, then run this again."
    say "   fleetctl $(fleetctl --version)"
  fi
}

# --- Linux only ------------------------------------------------------------------------------

# Find the package manager and how to become root; nothing is installed here.
linux_setup() {
  if have apt-get; then
    pm=apt
  elif have dnf; then
    pm=dnf
  elif have pacman; then
    pm=pacman
  else
    fail "No apt-get, dnf or pacman was found on this Linux machine." \
      "Install git, tar, unzip, bash and the Herdr app's desktop libraries yourself, then run this again."
  fi
  if [ "$(id -u)" = 0 ]; then
    sudo=
  elif have sudo; then
    sudo=sudo
  else
    sudo=missing
  fi
  updated=0
}

# have_packages <package...>: true when the package manager has every one installed.
have_packages() {
  case "$pm" in
    apt) dpkg -s "$@" >/dev/null 2>&1 ;;
    dnf) rpm -q "$@" >/dev/null 2>&1 ;;
    pacman) pacman -Q "$@" >/dev/null 2>&1 ;;
  esac
}

# packages <why> <package...>: install them with the system's package manager, as root.
packages() {
  why=$1
  shift
  if [ "$sudo" = missing ]; then
    fail "Installing $* needs root, and sudo is not on this machine." \
      "Run this again as root, or install sudo first."
  fi
  case "$pm" in
    apt)
      if [ "$updated" = 0 ]; then
        run $sudo apt-get update || fail "apt-get update failed." "Read its message above, then run this again."
        updated=1
      fi
      run $sudo env DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends "$@" ;;
    dnf) run $sudo dnf install -y "$@" ;;
    pacman) run $sudo pacman -S --needed --noconfirm "$@" ;;
  esac || fail "The package manager could not install $why." "Read its message above, then run this again."
}

# The libraries the Herdr app loads (Report 11); a headless machine needs them too to run it.
desktop_libraries() {
  case "$pm" in
    apt) set -- libxcb1 libfontconfig1 libxkbcommon0 libxkbcommon-x11-0 libegl1 libvulkan1 \
      mesa-vulkan-drivers libwayland-client0 libwayland-egl1 fonts-dejavu-core ;;
    dnf) set -- libxcb fontconfig libxkbcommon libxkbcommon-x11 mesa-libEGL vulkan-loader \
      mesa-vulkan-drivers libwayland-client libwayland-egl dejavu-sans-fonts ;;
    pacman) set -- libxcb fontconfig libxkbcommon libxkbcommon-x11 mesa vulkan-icd-loader \
      vulkan-swrast wayland ttf-dejavu ;;
  esac
  if have_packages "$@"; then
    say "   desktop libraries: already installed"
  else
    say "   desktop libraries: missing; installing them with $pm"
    packages "the Herdr app's desktop libraries" "$@"
  fi
}

# git, and the programs the Herdr, Bun and agent installers need.
base_tools() {
  missing=
  for tool in git tar unzip bash; do
    if have "$tool"; then
      say "   $tool: already installed"
    else
      say "   $tool: missing"
      missing="$missing $tool"
    fi
  done
  if [ -n "$missing" ]; then
    # shellcheck disable=SC2086
    packages "${missing# }" $missing
  fi
}

main "$@"
