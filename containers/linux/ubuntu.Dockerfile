# Ubuntu LTS: native arm64 (fc-ubuntu) and amd64 under emulation (fc-ubuntu-x64) (containers/linux/README.md). Built and run on the Mac only, never on the PC.
FROM ubuntu:26.04
ARG BUN_VERSION=1.4.2
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends openssh-server git curl ca-certificates unzip \
 && rm -rf /var/lib/apt/lists/*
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
COPY entrypoint.sh /usr/local/bin/fleet-entrypoint
EXPOSE 22
ENTRYPOINT ["/usr/local/bin/fleet-entrypoint"]
