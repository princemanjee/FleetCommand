# Kali Linux desktop (on the Mac only)

A Kali Linux (`kalilinux/kali-rolling`, native arm64) desktop with Xfce, Metasploit and the `kali-linux-headless` tool set, opened in a web browser through the same Guacamole as the Linux containers (`containers/linux/README.md`). It is not a Sector: no herdr-core and no FleetCommand install, so `bun run linux:containers` and `bun run linux:test` leave it out.

```sh
docker compose -f containers/kali/compose.yaml up -d --build   # build and start fc-kali
bun run linux:desktops                                          # (re)write Guacamole's sign-in file
```

Guacamole lists it as **fc-kali (Kali Linux, full desktop)**. It is served the way the full Linux desktops are: Xfce over xrdp on port 3389 (`../linux/xrdp-setup.sh`), on the containers' own network `fc-linux_default` only, nothing published on the Mac; clipboard, sound, resizing and the `Fleet files` folder work.

- User `kali`, no password, with `sudo` without one. xrdp accepts any login, so the only gate is Guacamole's sign-in.
- Metasploit: PostgreSQL starts with the container and `msfdb init` runs once; open a terminal and run `msfconsole` (`db_status` shows the database connected).
- `NET_ADMIN` and `NET_RAW` are granted so nmap SYN scans, tcpdump and the like work. Point them only at machines you are allowed to test.
- Kept across rebuilds: the home (`fc-kali-home`), the Metasploit database (`fc-kali-msf`) and its config (`fc-kali-msf-config`).
