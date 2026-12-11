# Rocky Linux, native arm64 (containers/linux/README.md). Built and run on the Mac only, never on the PC.
FROM rockylinux/rockylinux:10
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
# The desktop the owner reaches through Guacamole (fleet-desktop, task P2.SS1.SH1.T69). Rocky 10, like
# RHEL 10, has no X server to serve over VNC (no TigerVNC, no Xvfb), so its desktop is Weston, a Wayland
# desktop, served over RDP; the FleetCommand window runs in it through Xwayland. Weston is in EPEL,
# which needs the CodeReady Builder repository on. openssl makes the RDP server's TLS certificate.
RUN dnf install -y epel-release dnf-plugins-core && dnf config-manager --set-enabled crb \
 && dnf install -y weston xorg-x11-server-Xwayland openssl procps-ng && dnf clean all
ENV FLEET_DESKTOP_KIND=weston
# The full desktop (DESKTOP=full: bun run linux:containers -- --desktop rocky=full): Firefox, a file
# manager and an editor in Weston. Rocky 10 has no Xfce, no X server and no xrdp, so no sound or
# file transfer here; Weston's RDP carries the clipboard. The default, DESKTOP=window, leaves them out.
ARG DESKTOP=window
RUN if [ "$DESKTOP" = full ]; then \
   dnf install -y firefox nautilus gnome-text-editor google-noto-sans-fonts dbus-x11 && dnf clean all; \
 fi
ENV FLEET_DESKTOP_MODE=$DESKTOP
COPY entrypoint.sh /usr/local/bin/fleet-entrypoint
# The keeper that installs FleetCommand with the Linux installer and keeps it current.
COPY fleet-install.sh /usr/local/bin/fleet-install
# The desktop and its FleetCommand window.
COPY fleet-desktop.sh /usr/local/bin/fleet-desktop
EXPOSE 22 3389
ENTRYPOINT ["/usr/local/bin/fleet-entrypoint"]
