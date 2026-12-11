# Arch Linux: the official image, amd64 only, so it runs under emulation (containers/linux/README.md). Built and run on the Mac only, never on the PC.
FROM archlinux:latest
ARG BUN_VERSION=1.4.2
# Under the Mac's amd64 emulation a process cannot install a seccomp filter ("prctl(PR_SET_SECCOMP):
# Invalid argument"). pacman's download sandbox needs one, so it is switched off; OpenSSH 10's sshd
# cannot run without one, so this container serves SSH with Dropbear (FLEET_SSHD below). OpenSSH
# stays installed for the ssh client and ssh-keygen.
RUN sed -i '/^\[options\]/a DisableSandbox' /etc/pacman.conf \
 && pacman -Syu --noconfirm openssh dropbear git unzip && pacman -Scc --noconfirm
ENV FLEET_SSHD=dropbear
# The Herdr app's desktop libraries: the one step of the Linux installer that needs root (it would
# run the package manager with sudo, and `fleet` has none), so the image has them and the installer
# finds them installed. The list is desktop_libraries() in scripts/install.sh; keep the two in step.
RUN pacman -S --needed --noconfirm libxcb fontconfig libxkbcommon libxkbcommon-x11 mesa vulkan-icd-loader vulkan-swrast wayland ttf-dejavu && pacman -Scc --noconfirm
# Bun, pinned to the version the repository is built with (also linked into /usr/bin, since Dropbear's
# PATH for a command is /usr/bin:/bin).
RUN curl -fsSL https://bun.sh/install | BUN_INSTALL=/usr/local bash -s "bun-v${BUN_VERSION}" \
 && bun --version \
 && ln -sf /usr/local/bin/bun /usr/bin/bun
# herdr-core (hc), through Herdr's official installer, pinned to the fleet's version: it is what
# makes the container a Sector (`hc machine add` on the Mac reaches it over SSH). Nothing signs in.
ARG HC_VERSION=0.1.22
RUN curl -fsSL https://releases.herdr.dev/core/install.sh | HC_VERSION="${HC_VERSION}" HC_INSTALL_DIR=/usr/local/bin sh \
 && hc --version \
 && ln -sf /usr/local/bin/herdr-core /usr/bin/herdr-core && ln -sf /usr/local/bin/herdr-core /usr/bin/hc
# The `fleet` user Commanders sign in as over SSH (key only; "*" is no password, not a locked account).
RUN useradd -m -s /bin/bash fleet && usermod -p "*" fleet \
 && git config --system --add safe.directory /srv/fleetcommand.git
# The desktop the owner reaches through Guacamole (fleet-desktop, task P2.SS1.SH1.T69): an Xfce
# session on TigerVNC's X server, with the FleetCommand window in it.
RUN pacman -S --needed --noconfirm tigervnc xfce4 && pacman -Scc --noconfirm
# The full desktop (DESKTOP=full: bun run linux:containers -- --desktop arch=full): Firefox, a file
# manager and an editor in the Xfce session. Arch has no xrdp in its repositories, so it stays on VNC
# (clipboard and window resizing, no sound or file transfer). The default, DESKTOP=window, leaves
# them out.
ARG DESKTOP=window
RUN if [ "$DESKTOP" = full ]; then \
   pacman -Syu --needed --noconfirm firefox thunar mousepad gvfs xclip noto-fonts && pacman -Scc --noconfirm; \
 fi
ENV FLEET_DESKTOP_MODE=$DESKTOP
COPY entrypoint.sh /usr/local/bin/fleet-entrypoint
# The keeper that installs FleetCommand with the Linux installer and keeps it current.
COPY fleet-install.sh /usr/local/bin/fleet-install
# The desktop and its FleetCommand window.
COPY fleet-desktop.sh /usr/local/bin/fleet-desktop
EXPOSE 22 5900
ENTRYPOINT ["/usr/local/bin/fleet-entrypoint"]
