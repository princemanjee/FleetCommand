# Ubuntu LTS: native arm64 (fc-ubuntu) and amd64 under emulation (fc-ubuntu-x64) (containers/linux/README.md). Built and run on the Mac only, never on the PC.
FROM ubuntu:26.04
ARG BUN_VERSION=1.4.2
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends openssh-server git curl ca-certificates unzip \
 && rm -rf /var/lib/apt/lists/*
# The Herdr app's desktop libraries: the one step of the Linux installer that needs root (it would
# run the package manager with sudo, and `fleet` has none), so the image has them and the installer
# finds them installed. The list is desktop_libraries() in scripts/install.sh; keep the two in step.
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends libxcb1 libfontconfig1 libxkbcommon0 libxkbcommon-x11-0 libegl1 libvulkan1 mesa-vulkan-drivers libwayland-client0 libwayland-egl1 fonts-dejavu-core \
 && rm -rf /var/lib/apt/lists/*
# Under the Mac's amd64 emulation Ubuntu's GNU tar cannot create a file it unpacks ("Cannot open:
# Function not implemented"; on a real x86_64 machine it can), so the emulated container
# (fc-ubuntu-x64) unpacks with bsdtar, put first on PATH as tar. Herdr's installer needs it.
ARG TARGETARCH
RUN if [ "$TARGETARCH" = amd64 ]; then \
   apt-get update \
   && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends libarchive-tools \
   && rm -rf /var/lib/apt/lists/* \
   && ln -s /usr/bin/bsdtar /usr/local/bin/tar; \
 fi
# Bun, pinned to the version the repository is built with.
RUN curl -fsSL https://bun.sh/install | BUN_INSTALL=/usr/local bash -s "bun-v${BUN_VERSION}" \
 && bun --version
# herdr-core (hc), through Herdr's official installer, pinned to the fleet's version: it is what
# makes the container a Sector (`hc machine add` on the Mac reaches it over SSH). Nothing signs in.
ARG HC_VERSION=0.1.22
RUN curl -fsSL https://releases.herdr.dev/core/install.sh | HC_VERSION="${HC_VERSION}" HC_INSTALL_DIR=/usr/local/bin sh \
 && hc --version
# The `fleet` user Commanders sign in as over SSH (key only; "*" is no password, not a locked account).
RUN useradd -m -s /bin/bash fleet && usermod -p "*" fleet \
 && git config --system --add safe.directory /srv/fleetcommand.git
# The desktop the owner reaches through Guacamole (fleet-desktop, task P2.SS1.SH1.T69): an Xfce
# session on TigerVNC's X server, with the FleetCommand window in it.
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends tigervnc-standalone-server xfce4 xfce4-terminal dbus-x11 procps \
 && rm -rf /var/lib/apt/lists/*
# The full desktop (DESKTOP=full: bun run linux:containers -- --desktop ubuntu=full): Xfce with a browser,
# file manager and editor, served over xrdp (clipboard, sound, window resizing and file transfer
# through Guacamole). The default, DESKTOP=window, leaves all of this out.
ARG DESKTOP=window
COPY xrdp-setup.sh /usr/local/lib/xrdp-setup.sh
RUN if [ "$DESKTOP" = full ]; then \
   apt-get update \
   && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends xrdp xorgxrdp pipewire pipewire-pulse wireplumber pipewire-module-xrdp pulseaudio-utils thunar mousepad xclip gvfs fonts-noto-core xfce4-goodies gpg \
   && install -d -m 0755 /etc/apt/keyrings \
   && curl -fsSL https://packages.mozilla.org/apt/repo-signing-key.gpg -o /etc/apt/keyrings/packages.mozilla.org.asc \
   && echo "deb [signed-by=/etc/apt/keyrings/packages.mozilla.org.asc] https://packages.mozilla.org/apt mozilla main" > /etc/apt/sources.list.d/mozilla.list \
   && printf "Package: *\\nPin: origin packages.mozilla.org\\nPin-Priority: 1000\\n" > /etc/apt/preferences.d/mozilla \
   && apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends firefox \
   && rm -rf /var/lib/apt/lists/* \
   && /usr/local/lib/xrdp-setup.sh; \
 fi
ENV FLEET_DESKTOP_MODE=$DESKTOP
COPY entrypoint.sh /usr/local/bin/fleet-entrypoint
# The keeper that installs FleetCommand with the Linux installer and keeps it current.
COPY fleet-install.sh /usr/local/bin/fleet-install
# The desktop and its FleetCommand window.
COPY fleet-desktop.sh /usr/local/bin/fleet-desktop
EXPOSE 22 5900 3389
ENTRYPOINT ["/usr/local/bin/fleet-entrypoint"]
