# Kali Linux desktop with Metasploit, reached through Guacamole (containers/kali/README.md).
# Native arm64 on the Mac. Not a fleet Sector: no herdr-core, no FleetCommand install.
FROM kalilinux/kali-rolling
ENV DEBIAN_FRONTEND=noninteractive
# The full desktop, the same way the full Linux desktops are served: Xfce over xrdp.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      kali-desktop-xfce xrdp xorgxrdp dbus-x11 xclip procps sudo \
      pipewire pipewire-pulse wireplumber pipewire-module-xrdp pulseaudio-utils \
      firefox-esr mousepad thunar xfce4-terminal fonts-noto-core \
 && rm -rf /var/lib/apt/lists/*
# Metasploit with its PostgreSQL database, and the everyday Kali tool set.
RUN apt-get update \
 && apt-get install -y --no-install-recommends metasploit-framework postgresql kali-linux-headless \
 && rm -rf /var/lib/apt/lists/*
COPY --from=linux xrdp-setup.sh /usr/local/lib/xrdp-setup.sh
RUN sh /usr/local/lib/xrdp-setup.sh
# The `kali` user the desktop signs in as ("*" is no password); sudo without one for root-only tools.
RUN useradd -m -s /bin/zsh -G sudo kali && usermod -p "*" kali \
 && echo 'kali ALL=(ALL) NOPASSWD:ALL' >/etc/sudoers.d/kali && chmod 440 /etc/sudoers.d/kali
COPY entrypoint.sh /usr/local/bin/kali-entrypoint
RUN chmod 755 /usr/local/bin/kali-entrypoint
EXPOSE 3389
ENTRYPOINT ["/usr/local/bin/kali-entrypoint"]
