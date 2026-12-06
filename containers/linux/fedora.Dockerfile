# Fedora, native arm64 (containers/linux/README.md). Built and run on the Mac only, never on the PC.
FROM fedora:latest
ARG BUN_VERSION=1.4.2
RUN dnf install -y openssh-server git unzip which tar && dnf clean all
# The Herdr app's desktop libraries: the one step of the Linux installer that needs root (it would
# run the package manager with sudo, and `fleet` has none), so the image has them and the installer
# finds them installed. The list is desktop_libraries() in scripts/install.sh; keep the two in step.
RUN dnf install -y libxcb fontconfig libxkbcommon libxkbcommon-x11 mesa-libEGL vulkan-loader mesa-vulkan-drivers libwayland-client libwayland-egl dejavu-sans-fonts && dnf clean all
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
RUN dnf install -y tigervnc-server-minimal xfce4-session xfwm4 xfce4-panel xfdesktop xfce4-settings xfce4-terminal dbus-x11 procps-ng && dnf clean all
# The full desktop (DESKTOP=full: bun run linux:containers -- --desktop fedora=full): Xfce with a browser,
# file manager and editor, served over xrdp (clipboard, sound, window resizing and file transfer
# through Guacamole). The default, DESKTOP=window, leaves all of this out.
ARG DESKTOP=window
COPY xrdp-setup.sh /usr/local/lib/xrdp-setup.sh
RUN if [ "$DESKTOP" = full ]; then \
   dnf install -y xrdp xorgxrdp pipewire-module-xrdp pipewire-pulseaudio pulseaudio-utils thunar mousepad xclip gvfs google-noto-sans-fonts xfce4-whiskermenu-plugin firefox \
   && dnf clean all \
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
