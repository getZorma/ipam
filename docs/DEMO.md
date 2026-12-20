# Demodaten

`pnpm db:seed:demo` füllt eine migrierte Datenbank mit einem kleinen, vollständigen Bestand für
Entwicklung, End-to-End-Tests und Vorführungen.

```bash
pnpm dev:services && pnpm db:migrate
pnpm db:seed:demo          # idempotent – ein zweiter Lauf ändert nichts
pnpm dev                   # http://localhost:3000/login
```

- **Idempotent:** Jedes Objekt wird über seinen natürlichen Schlüssel gesucht (Standort-Code,
  Kundennummer, CIDR, Adresse, E-Mail) und nur angelegt, wenn es fehlt. Vorhandene Objekte werden
  nie überschrieben – wer Demodaten verändert hat, bekommt sie durch einen neuen Lauf nicht zurück.
  Für einen frischen Bestand die Datenbank neu anlegen und migrieren.
- **Über die Services:** Standorte, Netze, Gateways, Adressen, Zuweisungen und Tunnel entstehen
  über dieselben Service-Funktionen wie in der Oberfläche – inklusive Audit-Log (Akteur „Demo
  Superadmin“). Nur die Konten werden direkt geschrieben, weil der reguläre Weg (Einladung) kein
  festes Passwort kennt.
- **Nicht für die Produktion:** Die Passwörter stehen in diesem Dokument. Mit
  `NODE_ENV=production` bricht das Skript ab (erzwingen: `IPAM_ALLOW_DEMO_SEED=1`). Das Skript
  läuft mit `tsx` gegen die Quellen und ist nicht Teil des Produktions-Images.

Quelle: [`scripts/lib/demo-seed.ts`](../scripts/lib/demo-seed.ts) · Test:
`tests/integration/demo/demo-seed.test.ts`.

## Konten

Alle Konten sind lokale Konten ohne 2FA und verwenden dasselbe Passwort:

**`Zorma-IPAM-2026!`** (überschreibbar beim Anlegen mit `DEMO_PASSWORD=… pnpm db:seed:demo`)

| E-Mail                           | Name            | Rolle          | Scope                     | Oberfläche |
| -------------------------------- | --------------- | -------------- | ------------------------- | ---------- |
| `superadmin@demo.example.test`   | Demo Superadmin | Superadmin     | global                    | Betrieb    |
| `netadmin@demo.example.test`     | Nina Netzadmin  | Netzadmin      | global                    | Betrieb    |
| `netadmin.fra@demo.example.test` | Frank Frankfurt | Netzadmin      | Standort FRA1             | Betrieb    |
| `operator@demo.example.test`     | Olga Operator   | Operator       | global                    | Betrieb    |
| `readonly@demo.example.test`     | Rolf Readonly   | Nur lesen      | global                    | Betrieb    |
| `admin@nordwind.example.test`    | Nora Nordwind   | Kunde-Admin    | Kunde K10001 (Nordwind)   | Portal     |
| `user@nordwind.example.test`     | Nils Nordwind   | Kunde-Benutzer | Kunde K10001 (Nordwind)   | Portal     |
| `admin@alpenblick.example.test`  | Anna Alpenblick | Kunde-Admin    | Kunde K10002 (Alpenblick) | Portal     |
| `leser@alpenblick.example.test`  | Lars Alpenblick | Nur lesen      | Kunde K10002 (Alpenblick) | Portal     |

Gateway-Änderungen („Netz bearbeiten“) verlangen eine höchstens 15 Minuten alte Anmeldung; der
Dialog zur erneuten Anmeldung nimmt dasselbe Passwort.

## Bestand

**Standorte:** `FRA1` Frankfurt 1, `BER1` Berlin 1, `MUC1` München 1 – jeweils mit VLANs
(FRA1: 10 Management, 100 Shared Hosting, 110 Kunde Nordwind, 200 DMZ, 300 Clients; BER1: 10, 120;
MUC1: 10, 20).

**Kunden:** `K10001` Nordwind Logistik GmbH, `K10002` Alpenblick Hosting AG.

**Prefix-Baum:**

```text
10.0.0.0/8                 Container  RFC 1918 – privat
├─ 10.10.0.0/16            Container  Frankfurt 1                       FRA1
│  ├─ 10.10.0.0/24         FRA1 Management      VRRP-VIP .1 + Mitglieder .2/.3
│  ├─ 10.10.10.0/24        Nordwind – Server    → Kunde Nordwind
│  │                       primary .1, VRRP-VIP .254, Mitglieder .252/.253, DHCP .100–.149
│  ├─ 10.10.20.0/24        Shared Hosting       geteilt: .10/.11 → Nordwind, .20/.21 → Alpenblick,
│  │                                            .30 vom Betrieb gesperrt
│  ├─ 10.10.30.0/24        FRA1 Clients         DHCP-Server, Bereiche .50–.199 und .200–.239
│  ├─ 10.10.40.0/23        FRA1 DMZ             primary .1, secondary .2
│  └─ 10.10.99.0/24        FRA1 Altnetz         Status „abgekündigt“, keine Gateways
├─ 10.20.0.0/16            Container  Berlin 1                          BER1
│  ├─ 10.20.0.0/24         BER1 Management      VRRP-VIP .1 + Mitglieder
│  ├─ 10.20.10.0/24        Alpenblick – Plattform → Kunde Alpenblick
│  └─ 10.20.20.0/24        BER1 Reserve         Status „reserviert“
├─ 10.30.0.0/16            Container  München 1                         MUC1
│  ├─ 10.30.0.0/24         MUC1 Management
│  └─ 10.30.20.0/24        MUC1 Büro            DHCP-Relay, Bereich .50–.200
└─ 10.255.0.0/24           Container  Transfernetze IPv4 (VPN-Pool, /30 je Tunnel)
   ├─ 10.255.0.0/30        Transfernetz „FRA1–BER1 Backbone“
   └─ 10.255.0.4/30        Transfernetz „FRA1–MUC1 Büroanbindung“
198.51.100.0/24            Container  Öffentlich IPv4
├─ 198.51.100.0/28         Nordwind – öffentlich → Kunde Nordwind       FRA1
└─ 198.51.100.64/26        Öffentlich – Einzel-IPs: .70 → Alpenblick     FRA1
2001:db8::/32              Container  IPv6 Provider-Block
├─ 2001:db8:10::/48        Container  Frankfurt 1 (IPv6)                FRA1
│  ├─ 2001:db8:10:10::/64  Nordwind – Server (IPv6) → Kunde Nordwind
│  │                       primary ::1, VRRP-VIP ::fe, Mitglied ::fc
│  └─ 2001:db8:10:20::/64  Shared Hosting (IPv6): ::10 → Nordwind, ::20 → Alpenblick
└─ 2001:db8:20::/48        Container  Berlin 1 (IPv6)                   BER1
   └─ 2001:db8:20:10::/64  Alpenblick – Plattform (IPv6) → Kunde Alpenblick
```

**Adressen mit besonderem Zustand** (für Tests der Kundenrechte):

| Adresse        | Netz              | Zustand                                                   |
| -------------- | ----------------- | --------------------------------------------------------- |
| `10.10.10.1`   | Nordwind – Server | Gateway (primary) – nie über die Adresspflege änderbar    |
| `10.10.10.21`  | Nordwind – Server | reserviert                                                |
| `10.10.10.30`  | Nordwind – Server | vom Betrieb gesperrt (`staffLocked`), interne Notiz       |
| `10.10.10.120` | Nordwind – Server | Status `dhcp` im DHCP-Bereich – für Kunden nicht änderbar |
| `10.10.20.10`  | Shared Hosting    | Einzel-IP von Nordwind in einem geteilten Netz            |
| `10.10.20.20`  | Shared Hosting    | Einzel-IP von Alpenblick – für Nordwind unsichtbar        |

**VPN:** Pool „Transfernetze IPv4“ (`10.255.0.0/24`, Standard-Pool) und zwei Tunnel mit
automatisch vergebenem Transfernetz: „FRA1–BER1 Backbone“ (WireGuard, aktiv) und „FRA1–MUC1
Büroanbindung“ (IPsec IKEv2, geplant). Es gibt keine offenen Überschneidungen.
