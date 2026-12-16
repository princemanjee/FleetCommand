# The Windows release is not code-signed

Status: needs-triage
Type: grilling

`fleetctl-windows-x64.exe` carries no Authenticode signature, so SmartScreen may warn on a browser download, as Gatekeeper does on the Mac (decision D24 chose ad hoc signing there). This is the owner's decision: a certificate costs money. Ask whether the release stays unsigned (and the Installation Guide gets SmartScreen steps like the Gatekeeper ones) or gets a certificate.

Done when: the owner has decided and the docs say what a Windows user sees.
