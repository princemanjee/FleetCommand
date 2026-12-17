# Kali Linux (kali-rolling), native arm64 (containers/linux/README.md). Built and run on the Mac only, never on
# the PC. A FleetCommand Linux container like the other six (the same SSH, herdr-core, keeper and desktop), always
# with the full desktop (Xfce over xrdp), and with Metasploit and Kali's everyday tool set besides.
FROM kalilinux/kali-rolling
ARG BUN_VERSION=1.4.2
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends openssh-server git curl ca-certificates unzip sudo \
 && rm -rf /var/lib/apt/lists/*
# The Herdr app's desktop libraries: the one step of the Linux installer that needs root, so the image has them and
# the installer finds them installed. The list is desktop_libraries() in scripts/install.sh; keep the two in step.
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends libxcb1 libfontconfig1 libxkbcommon0 libxkbcommon-x11-0 libegl1 libvulkan1 mesa-vulkan-drivers libwayland-client0 libwayland-egl1 fonts-dejavu-core \
 && rm -rf /var/lib/apt/lists/*
# Bun, pinned to the version the repository is built with.
RUN curl -fsSL https://bun.sh/install | BUN_INSTALL=/usr/local bash -s "bun-v${BUN_VERSION}" \
 && bun --version
# herdr-core (hc), through Herdr's official installer, pinned to the fleet's version: it is what makes the container
# a Sector (`hc machine add` on the Mac reaches it over SSH). Nothing signs in.
ARG HC_VERSION=0.1.22
RUN curl -fsSL https://releases.herdr.dev/core/install.sh | HC_VERSION="${HC_VERSION}" HC_INSTALL_DIR=/usr/local/bin sh \
 && hc --version
# The `fleet` user Commanders sign in as over SSH (key only; "*" is no password, not a locked account), uid 1000 so
# the home volume an earlier Kali build made (its `kali` user was 1000) stays its own. Unlike the other six, `fleet`
# has sudo without a password here: Kali's tools (nmap's SYN scan, tcpdump, msfdb) want root.
RUN useradd -m -u 1000 -s /bin/bash fleet && usermod -p "*" fleet \
 && echo 'fleet ALL=(ALL) NOPASSWD:ALL' >/etc/sudoers.d/fleet && chmod 440 /etc/sudoers.d/fleet \
 && git config --system --add safe.directory /srv/fleetcommand.git
# The full desktop, always: Kali's Xfce with a browser, file manager and editor, served over xrdp (clipboard, sound,
# window resizing and file transfer through Guacamole), the way the other full desktops are.
ARG DESKTOP=full
COPY xrdp-setup.sh /usr/local/lib/xrdp-setup.sh
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends kali-desktop-xfce xrdp xorgxrdp dbus-x11 procps xclip \
      pipewire pipewire-pulse wireplumber pipewire-module-xrdp pulseaudio-utils \
      firefox-esr mousepad thunar xfce4-terminal gvfs fonts-noto-core \
 && rm -rf /var/lib/apt/lists/* \
 && /usr/local/lib/xrdp-setup.sh
# No blanking or lock: Kali's Xfce starts xfce4-screensaver and xfce4-power-manager, which blank the screen after five
# minutes (Guacamole then showed only black) and would lock it with a password `fleet` does not have. The session
# turns X's own blanking off at sign-in.
RUN rm -f /etc/xdg/autostart/xfce4-screensaver.desktop /etc/xdg/autostart/xfce4-power-manager.desktop \
 && printf '%s\n' '[Desktop Entry]' 'Type=Application' 'Name=No screen blanking' 'Exec=xset s off -dpms' \
      'NoDisplay=true' >/etc/xdg/autostart/fleet-no-blank.desktop
# Metasploit with its PostgreSQL database, and Kali's everyday tool set.
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends metasploit-framework postgresql kali-linux-headless \
 && rm -rf /var/lib/apt/lists/*
ENV FLEET_DESKTOP_MODE=full
COPY entrypoint.sh /usr/local/bin/fleet-entrypoint
# What Kali starts besides (the entrypoint runs it as root): PostgreSQL and Metasploit's database.
COPY kali-start.sh /usr/local/bin/fleet-start-extra
# The keeper that installs FleetCommand with the Linux installer and keeps it current.
COPY fleet-install.sh /usr/local/bin/fleet-install
# The desktop and its FleetCommand window.
COPY fleet-desktop.sh /usr/local/bin/fleet-desktop
EXPOSE 22 3389
ENTRYPOINT ["/usr/local/bin/fleet-entrypoint"]
