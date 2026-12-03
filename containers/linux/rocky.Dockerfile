# Rocky Linux, native arm64 (containers/linux/README.md). Built and run on the Mac only, never on the PC.
FROM rockylinux/rockylinux:10
ARG BUN_VERSION=1.4.2
RUN dnf install -y openssh-server git unzip which && dnf clean all
# Bun, pinned to the version the repository is built with.
RUN curl -fsSL https://bun.sh/install | BUN_INSTALL=/usr/local bash -s "bun-v${BUN_VERSION}" \
 && bun --version
# The `fleet` user Commanders sign in as over SSH (key only; "*" is no password, not a locked account).
RUN useradd -m -s /bin/bash fleet && usermod -p "*" fleet \
 && git config --system --add safe.directory /srv/fleetcommand.git
COPY entrypoint.sh /usr/local/bin/fleet-entrypoint
EXPOSE 22
ENTRYPOINT ["/usr/local/bin/fleet-entrypoint"]
