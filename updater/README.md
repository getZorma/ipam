# @zorma-ipam/updater

`ipamctl` und der Updater-Service von Zorma IPAM (Arbeitspaket **AP-B6**).

- Eine Implementierung der Update-Logik für beide Auslöser: Web-Updater und `setup.sh`.
- Verträge: [`packages/updater-contract`](../packages/updater-contract) (Zod-Schemata) und
  [`docs/contracts/ipamctl.md`](../docs/contracts/ipamctl.md) (CLI, Journal, Exit-Codes).
- Der Updater teilt mit der Web-App nur das Vertragspaket – nie Code aus `src/`.

```bash
pnpm --filter @zorma-ipam/updater dev -- version   # ipamctl aus dem Quelltext
pnpm --filter @zorma-ipam/updater build            # bündelt nach dist/ipamctl.mjs
```
