# Support: Windows (PC) notes

What to gather on the PC before you ask for help. Every command is for PowerShell.

```powershell
fleetctl --version
herdr-app --version
hc --version
herdr-app status          # layout, overlays and any mod errors
fleetctl doctor
fleetctl recover
hc machine ls             # is the Mac connected?
```

- **Logs and records:** the ledger is in `<repo>\.fleet\ledger\events.jsonl`. Its mirror is in `W:\Code\Github\FleetCommand\.fleet\home\mirror\<spacedock>-<hash>\`.
- **A broken fleet home:** `fleetctl doctor --fix` restores the ledger from the mirror.
- **Window problems:** `herdr-app feedback "<what happened>"` drafts a report for you to review and send. It sends nothing by itself.
- **Before you share anything:** screenshots and logs from the PC show `C:\Users\<name>\…` paths, the Mac's LAN address and agent conversations. Check them first. A secret value is never printed: secrets stay in Windows Credential Manager, and `fleetctl secret` shows only their names.
