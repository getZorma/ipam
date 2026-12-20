# Betriebshandbuch

Für alle, die Zorma IPAM installieren und betreiben. Dieses Dokument beschreibt die Abläufe; die
vollständige Referenz zu `setup.sh` (alle Optionen und Exit-Codes) steht in
[installation.md](installation.md), der Aufbau des Stacks in [betrieb/stack.md](betrieb/stack.md).

**Inhalt:** [Überblick](#überblick) · [Installation](#installation) · [TLS](#tls-modi) ·
[Updates](#updates) · [Backup und Restore](#backup-und-restore) · [Rollback](#rollback) ·
[Entra ID](#microsoft-entra-id-einrichten) · [SMTP](#smtp) ·
[Audit-Aufbewahrung](#audit-aufbewahrung) · [Konfiguration](#konfiguration-ändern) ·
[Notfallzugang](#notfallzugang) · [Troubleshooting](#troubleshooting)

## Überblick

Zorma IPAM läuft als Docker-Stack `ipam` auf einem Swarm (ein einzelner Server genügt):

| Dienst    | Aufgabe                                                                     |
| --------- | --------------------------------------------------------------------------- |
| `proxy`   | Caddy: TLS, Weiterleitung an die App, Ports 80/443                          |
| `app`     | Oberfläche und API; ohne Docker-Socket, Dateisystem nur lesend              |
| `mariadb` | Datenbank (Volume `db_data`)                                                |
| `updater` | führt Updates, Backups und Rollbacks aus; einziger Dienst mit Docker-Socket |
| `backup`  | geplante Backups und der Löschlauf des Audit-Logs                           |

Alles, was den Betrieb verändert, läuft über **`ipamctl`** im Updater-Image – ausgelöst entweder
auf dem Server mit **`setup.sh`** oder in der Oberfläche unter **Administration → Updates und
Backups**. Beide Wege verwenden dieselbe Logik; `setup.sh` funktioniert auch, wenn App oder
Updater-Dienst defekt sind.

Auf dem Server liegt alles unter `IPAM_HOME` (Standard `/opt/zorma-ipam`):

```text
config/ipam.env     Konfiguration (0600)
config/secrets/     Secrets (0700/0600), Quelle der Docker Secrets
state/              installierte Version, Vorversion, Job-Journale (state/jobs/*.jsonl)
backups/            Datenbank-Dumps (*.sql.zst) und Metadaten (*.meta.json)
```

## Installation

### Voraussetzungen

- Debian, Ubuntu oder RHEL-Familie (Rocky, Alma, CentOS, Fedora), `amd64` oder `arm64`
- mindestens 2 GB RAM und 10 GB frei unter `IPAM_HOME`
- root-Rechte; Ports **80** und **443** frei
- eine Domain, die auf den Server zeigt (für Let's Encrypt)
- Zugriff auf `ghcr.io` (Images) und `github.com` (Release-Manifeste)
- Docker Engine ≥ 24, `curl`, `jq`, `openssl` – fehlende Pakete installiert `setup.sh` auf Wunsch

### Ablauf

```bash
curl -fsSLO https://github.com/getZorma/ipam/releases/latest/download/setup.sh
chmod +x setup.sh
sudo ./setup.sh install
```

`setup.sh install` fragt der Reihe nach:

1. **Domain** und **TLS-Modus** (siehe [TLS-Modi](#tls-modi))
2. **Update-Kanal** – `stable` oder `beta`
3. **SMTP** – optional, siehe [SMTP](#smtp)
4. **Microsoft Entra ID** – optional, lässt sich später in der Oberfläche einrichten
5. **Backup-Zeitplan** und Aufbewahrung
6. **Erster Administrator** – E-Mail-Adresse und Name

Danach prüft das Skript Docker und Swarm (und aktiviert Swarm bei Bedarf), erzeugt die Secrets,
lädt das Release-Manifest, **prüft dessen Ed25519-Signatur** gegen die im Skript eingebetteten
Schlüssel und startet die Installation. Am Ende zeigt es einen **Einmal-Link** (7 Tage gültig), über
den der erste Administrator sein Passwort setzt. Dieses Konto ist ein lokales Konto mit der Rolle
Superadmin – es bleibt der Notfallzugang, auch wenn später Entra ID aktiviert wird.

Nach der Installation:

```bash
sudo ./setup.sh status          # Version, Dienste, Health, letztes Backup
sudo ./setup.sh export-keys     # Verschlüsselungsschlüssel sichern – siehe unten
```

> **Schlüssel sichern.** `export-keys` schreibt `app_encryption_key` und `app_secret_key` mit einer
> Passphrase verschlüsselt in eine Datei. Ohne `app_encryption_key` sind TOTP-, VPN- und
> Entra-Secrets nach einem Totalverlust nicht wiederherstellbar – Datenbank-Backups enthalten nur
> Ciphertext. Datei und Passphrase getrennt von den Backups aufbewahren.

Unbeaufsichtigte Installation (`--non-interactive --config ipam.conf`) und alle Schlüssel der
Konfigurationsdatei: [installation.md](installation.md#nicht-interaktiv).

## TLS-Modi

| Modus      | Wann                                                                                                                        |
| ---------- | --------------------------------------------------------------------------------------------------------------------------- |
| `acme`     | Standard. Server ist aus dem Internet erreichbar: Let's Encrypt, automatisch. E-Mail-Adresse nötig.                         |
| `custom`   | Eigenes Zertifikat: `IPAM_TLS_CERT_FILE` und `IPAM_TLS_KEY_FILE` (PEM, Kette im Zertifikat).                                |
| `internal` | Selbstsigniertes Zertifikat der internen Caddy-CA – für Tests und isolierte Netze.                                          |
| `off`      | TLS endet an einem vorgelagerten Proxy oder Load Balancer. Die App spricht HTTP auf Port 80; `BASE_URL` bleibt `https://…`. |

Alle Modi außer `off` setzen HSTS und leiten HTTP auf HTTPS um.

Modus wechseln oder ein eigenes Zertifikat tauschen: `sudo ./setup.sh config` fragt den TLS-Modus
und – bei `custom` – die Pfade zu Zertifikat und Schlüssel ab (Enter übernimmt jeweils den
bisherigen Wert). Ein reiner Moduswechsel ohne Zertifikat geht auch direkt:

```bash
sudo ./setup.sh config set TLS_MODE=internal
```

Hinter einem vorgelagerten Proxy (`off`) muss dieser `X-Forwarded-For` setzen; `TRUST_PROXY_HOPS`
gibt an, wie viele Proxys vor der App stehen (Standard `1`), damit Audit-Log und Rate-Limits die
echte Client-Adresse sehen.

## Updates

Vor jedem Update legt `ipamctl` ein Backup an, spielt die Migrationen ein und tauscht die Dienste
nacheinander aus. Schlägt ein Schritt fehl, stellt es den vorherigen Stand **automatisch** wieder
her. Während des Updates ist die Anwendung für etwa ein bis zwei Minuten schreibgeschützt
(Wartungsmodus): Lesen funktioniert weiter, Schreibzugriffe werden mit einem Hinweis abgelehnt.

### Über die Oberfläche (Web-Updater)

1. Als **Superadmin** _Administration → Updates und Backups_ öffnen.
2. _Jetzt prüfen_ lädt den Kanal-Index. Verfügbare Versionen erscheinen mit Changelog und
   Kennzeichen: _Sicherheitsupdate_, _Nicht ohne Restore rückrollbar_, _Zwischenversion nötig_.
3. _Aktualisieren auf X.Y.Z_ wählen, die Zielversion zur Bestätigung eintippen und das Passwort
   erneut eingeben (die Anmeldung darf höchstens 5 Minuten alt sein).
4. Der Fortschritt läuft live mit. Die Seite darf geschlossen werden – der Job läuft auf dem Server
   weiter, und beim erneuten Öffnen erscheint der aktuelle Stand.

Ein Banner weist Superadmins auf neue Versionen hin (abschaltbar mit `UPDATE_CHECK_ENABLED=false`).
Meldet die Seite „Der Updater-Dienst ist nicht erreichbar“, hilft der Weg über die Shell.

### Über die Shell

```bash
sudo ./setup.sh update                    # neueste Version des eingestellten Kanals
sudo ./setup.sh update --version 1.4.2    # bestimmte Version
sudo ./setup.sh update --channel beta     # einmalig aus einem anderen Kanal
```

`setup.sh update` zeigt Changelog und Kennzeichen, fragt nach und gibt das Job-Journal live aus.
Verlangt ein Release einen Zwischenschritt (`minUpgradeFrom`), nennt das Skript den Pfad und
installiert zuerst die Zwischenversion.

Den Kanal dauerhaft wechseln: `sudo ./setup.sh config set UPDATE_CHANNEL=beta`.

### Ergebnis prüfen

| Exit-Code | Bedeutung                                                                                  |
| --------- | ------------------------------------------------------------------------------------------ |
| `0`       | Update erfolgreich                                                                         |
| `8`       | nichts zu tun – bereits aktuell                                                            |
| `4`       | Manifest abgelehnt (Signatur, Kanal, Versionspfad) – nichts verändert                      |
| `6`       | fehlgeschlagen, **automatisch zurückgerollt** – die Vorversion läuft wieder                |
| `7`       | fehlgeschlagen **und** Rollback fehlgeschlagen – siehe [Troubleshooting](#troubleshooting) |

## Backup und Restore

### Geplante Backups

Der Dienst `backup` erstellt nach `BACKUP_CRON` (Cron-Ausdruck in **UTC**, Standard `0 2 * * *`)
einen vollständigen Dump nach `IPAM_HOME/backups/` und räumt ältere auf:

| Einstellung               | Standard    | Bedeutung                                               |
| ------------------------- | ----------- | ------------------------------------------------------- |
| `BACKUP_CRON`             | `0 2 * * *` | Zeitplan                                                |
| `BACKUP_RETENTION_DAILY`  | `14`        | so viele tägliche Backups bleiben                       |
| `BACKUP_RETENTION_WEEKLY` | `8`         | so viele wöchentliche Backups bleiben                   |
| `BACKUP_AGE_RECIPIENTS`   | leer        | `age`-Empfänger; gesetzt ⇒ Backups werden verschlüsselt |

Zusätzlich entsteht vor jedem Update automatisch ein Backup.

Die Backups liegen auf demselben Server wie die Datenbank. **Kopieren Sie `IPAM_HOME/backups/`
regelmäßig auf ein anderes System** (rsync, Objektspeicher, Bandsicherung) – und getrennt davon die
mit `export-keys` gesicherten Schlüssel.

### Backup sofort erstellen

- Shell: `sudo ./setup.sh backup`
- Oberfläche: _Administration → Updates und Backups → Backup jetzt erstellen_ (Superadmin, mit
  erneuter Passwortabfrage). Die Liste zeigt Zeitpunkt, Größe, Version und Art jedes Backups
  (geplant, vor Update, manuell, Sicherheit).

### Wiederherstellen

Restore gibt es **nur über die Shell** – er ersetzt den gesamten aktuellen Datenbestand:

```bash
sudo ./setup.sh status                                   # letztes Backup und Version ansehen
ls -lh /opt/zorma-ipam/backups/
sudo ./setup.sh restore backups/<datei>.sql.zst
```

Ablauf: Prüfsumme prüfen → App anhalten → Sicherheits-Dump des aktuellen Stands → Import → das zum
Backup passende Release starten → Health prüfen. Der Sicherheits-Dump bleibt in `backups/` liegen,
falls der Restore selbst rückgängig gemacht werden soll. Mit `age` verschlüsselte Backups brauchen
zusätzlich `--identity <schlüsseldatei>`.

### Auf einem neuen Server wiederherstellen

Nach einem Totalverlust braucht es zwei Dinge: ein Backup und die mit `export-keys` gesicherten
Schlüssel. Die Schlüssel müssen **vor** der Installation an ihrem Platz liegen – `setup.sh install`
übernimmt vorhandene Secrets und erzeugt nur fehlende neu:

```bash
# 1. Schlüssel entschlüsseln (zeigt die Zeilen app_encryption_key=… und app_secret_key=…)
openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -md sha256 -in ipam-keys-….enc

# 2. je Schlüssel eine Datei mit genau diesem Wert anlegen
sudo install -d -m 0700 /opt/zorma-ipam/config /opt/zorma-ipam/config/secrets
sudo install -m 0600 /dev/stdin /opt/zorma-ipam/config/secrets/app_encryption_key   # Wert einfügen, Strg-D
sudo install -m 0600 /dev/stdin /opt/zorma-ipam/config/secrets/app_secret_key

# 3. installieren (gleiche Domain), Backup zurückkopieren, wiederherstellen
sudo ./setup.sh install
sudo cp <sicherung>/*.sql.zst <sicherung>/*.meta.json /opt/zorma-ipam/backups/
sudo ./setup.sh restore backups/<datei>.sql.zst
```

Ohne den ursprünglichen `app_encryption_key` lässt sich die Datenbank zwar einspielen, aber
TOTP-Geheimnisse und das Entra-Client-Secret sind dann nicht mehr lesbar: 2FA muss je Benutzer
zurückgesetzt und das Entra-Secret neu eingetragen werden.

## Rollback

```bash
sudo ./setup.sh rollback
```

setzt die Installation auf die **Vorversion** zurück (in der Oberfläche: _Updates und Backups → Auf
Vorversion zurück_). Was dabei passiert, hängt vom Release ab:

- **Normales Release:** Nur die Images werden zurückgesetzt. Die Datenbank bleibt, wie sie ist –
  Migrationen folgen der Expand/Contract-Regel, die Vorversion kann mit dem neueren Schema arbeiten.
  Daten, die seit dem Update erfasst wurden, bleiben erhalten.
- **Release mit dem Kennzeichen „Nicht ohne Restore rückrollbar“:** Das Schema wurde unumkehrbar
  geändert. Der Rollback spielt das Backup ein, das vor dem Update angelegt wurde – **Änderungen
  seit dem Update gehen verloren**. `setup.sh` weist vor dem Start darauf hin.

Ein automatisches Rollback nach einem fehlgeschlagenen Update (Exit-Code 6) braucht kein Eingreifen.

## Microsoft Entra ID einrichten

Entra ID (Microsoft 365) ist optional und kann jederzeit ein- und ausgeschaltet werden. Lokale
Konten funktionieren unabhängig davon immer. Unterstützt wird genau ein Tenant – der eigene.

### 1. App-Registrierung in Entra

Im [Entra Admin Center](https://entra.microsoft.com) unter _Identität → Anwendungen →
App-Registrierungen → Neue Registrierung_:

| Feld                    | Wert                                                               |
| ----------------------- | ------------------------------------------------------------------ |
| Name                    | z. B. „Zorma IPAM“                                                 |
| Unterstützte Kontotypen | **Nur Konten in diesem Organisationsverzeichnis** (ein Tenant)     |
| Umleitungs-URI          | Plattform **Web**: `https://<ihre-domain>/api/auth/entra/callback` |

Die genaue Umleitungs-URI zeigt die Seite _Administration → Anmeldung (Entra ID)_ an – sie leitet
sich aus `BASE_URL` ab und muss in Entra zeichengenau übereinstimmen.

Danach:

1. **Verzeichnis-ID (Tenant)** und **Anwendungs-ID (Client)** von der Übersichtsseite notieren.
2. _Zertifikate & Geheimnisse → Neuer geheimer Clientschlüssel_: den **Wert** kopieren (er wird
   nur einmal angezeigt) und das Ablaufdatum notieren.
3. _Tokenkonfiguration_: Soll das Mapping über **Gruppen** laufen, den Anspruch `groups`
   hinzufügen (Sicherheitsgruppen, als Gruppen-ID). Für App-Rollen ist nichts weiter nötig.

### 2. App-Rollen anlegen

Empfohlen ist das Mapping über **App-Rollen** – sie hängen an der Anwendung, nicht am Verzeichnis,
und funktionieren auch für Benutzer in sehr vielen Gruppen.

_App-Registrierung → App-Rollen → App-Rolle erstellen_, je IPAM-Rolle eine:

| Anzeigename     | Wert (frei wählbar, hier ein Vorschlag) | Zulässige Mitgliedstypen |
| --------------- | --------------------------------------- | ------------------------ |
| IPAM Superadmin | `IPAM.Superadmin`                       | Benutzer/Gruppen         |
| IPAM Netzadmin  | `IPAM.NetAdmin`                         | Benutzer/Gruppen         |
| IPAM Operator   | `IPAM.Operator`                         | Benutzer/Gruppen         |
| IPAM Nur lesen  | `IPAM.ReadOnly`                         | Benutzer/Gruppen         |

Dann unter _Unternehmensanwendungen → Zorma IPAM → Benutzer und Gruppen_ den Benutzern oder
Gruppen die Rollen zuweisen. Wer nur Zugewiesene hineinlassen will, setzt dort unter
_Eigenschaften_ „Zuweisung erforderlich“ auf **Ja**.

### 3. In Zorma IPAM eintragen

_Administration → Anmeldung (Entra ID)_, als Superadmin:

1. Tenant-ID, Client-ID und Client-Secret eintragen, das Ablaufdatum des Secrets angeben – die
   Seite warnt 30 Tage vor Ablauf.
2. **Rollen-Mapping** anlegen: Claim (App-Rolle oder Gruppen-Objekt-ID) → Rolle → Geltungsbereich
   (global, Standort oder Kunde). Beispiel: `IPAM.NetAdmin` → Netzadmin, global;
   `IPAM.Operator` → Operator, Standort FRA1.
3. Optional: **Standardrolle** für Benutzer ohne gemappten Claim (sonst kein Zugriff) und
   **Domains mit direkter Weiterleitung** – gibt jemand auf der Login-Seite eine Adresse dieser
   Domain ein, führt die Anmeldung direkt zu Microsoft.
4. **Aktivieren.** Beim Speichern prüft die Anwendung, ob der Tenant erreichbar ist.

So verhält sich die Anmeldung danach:

- Die Login-Seite zeigt zusätzlich „Mit Microsoft anmelden“. Konten entstehen bei der ersten
  Anmeldung automatisch, wenn ein Mapping (oder die Standardrolle) greift.
- Rollen aus Entra werden **bei jeder Anmeldung** neu abgeglichen und sind in Zorma IPAM nicht
  manuell änderbar. Wird eine App-Rolle entzogen, verliert der Benutzer sie bei der nächsten
  Anmeldung. Manuell vergebene Rollen bleiben daneben bestehen.
- Kundenkonten erhalten über Entra nie Betreiberrollen.
- Aktivieren lässt sich Entra nur, solange **mindestens ein lokaler Superadmin** existiert. Dieser
  meldet sich auch bei einer Domain mit direkter Weiterleitung über „Stattdessen mit Passwort
  anmelden“ an.

Die Werte lassen sich auch schon bei der Installation angeben (`IPAM_ENTRA_TENANT_ID`,
`IPAM_ENTRA_CLIENT_ID`, `IPAM_ENTRA_CLIENT_SECRET_FILE`); sie dienen nur der Erstbefüllung, danach
gilt die Konfiguration aus der Oberfläche. Läuft das Client-Secret ab: neues Secret in Entra
erzeugen und auf derselben Seite eintragen.

## SMTP

Ohne SMTP funktioniert alles – Einladungs- und Reset-Links werden dann der einladenden Person
einmalig angezeigt statt verschickt. Mit SMTP verschickt die Anwendung Einladungen,
Passwort-Resets und Bestätigungen für E-Mail-Änderungen.

| Einstellung     | Bedeutung                                                                                                     |
| --------------- | ------------------------------------------------------------------------------------------------------------- |
| `SMTP_HOST`     | Mailserver; leer = kein Versand                                                                               |
| `SMTP_SECURITY` | `starttls` (Standard, Port 587) · `tls` (implizites TLS, Port 465) · `none` (unverschlüsselt, Port 25)        |
| `SMTP_PORT`     | Port. Der Dialog schlägt ihn passend zur Verschlüsselung vor (587, 465 oder 25); bei `config set` mit angeben |
| `SMTP_USER`     | Benutzername; leer = ohne Anmeldung                                                                           |
| `SMTP_FROM`     | Absender, z. B. `Zorma IPAM <ipam@example.com>`                                                               |
| Passwort        | als Datei: `IPAM_SMTP_PASSWORD_FILE` – nie als Wert auf der Kommandozeile                                     |

Einrichten oder ändern:

```bash
sudo IPAM_SMTP_PASSWORD_FILE=/root/smtp.pw ./setup.sh config     # Dialog; übernimmt das Passwort aus der Datei
```

Einzelne Werte ohne Dialog:

```bash
sudo ./setup.sh config set SMTP_HOST=smtp.example.com SMTP_SECURITY=starttls SMTP_PORT=587 \
  SMTP_USER=ipam@example.com "SMTP_FROM=Zorma IPAM <ipam@example.com>"
```

`starttls` erzwingt die Verschlüsselung – bietet der Server sie nicht an, wird nicht gesendet.
`none` nur für ein Relay im selben, vertrauenswürdigen Netz verwenden. Testen: unter
_Administration → Benutzer und Rollen_ eine Einladung an die eigene Adresse schicken.

## Audit-Aufbewahrung

Jede Änderung landet im Audit-Log (_Werkzeuge → Audit-Log_), Gateway-Änderungen mit Begründung.
Das Log ist nur anfügbar: Der Datenbankbenutzer der Anwendung darf dort ausschließlich einfügen
und lesen, Trigger lehnen Ändern und Löschen ab.

Die Aufbewahrung steuert `AUDIT_RETENTION_DAYS`:

| Wert | Verhalten                                                  |
| ---- | ---------------------------------------------------------- |
| `0`  | **Standard:** unbegrenzt aufbewahren, nichts wird gelöscht |
| `N`  | Einträge, die älter als `N` Tage sind, werden gelöscht     |

```bash
sudo ./setup.sh config set AUDIT_RETENTION_DAYS=730     # zwei Jahre
```

Den Löschlauf führt der Dienst `backup` nach jedem geplanten Backup aus – mit dem
Migrationsbenutzer, nicht mit dem Benutzer der Anwendung. Gelöschte Einträge sind in älteren
Backups weiterhin enthalten; die Aufbewahrung der Backups (`BACKUP_RETENTION_*`) bestimmt also mit,
wie lange Audit-Daten insgesamt existieren. Die Zuweisungshistorie („wem gehörte Adresse X am
Datum Y?“) ist davon unabhängig und bleibt erhalten.

## Konfiguration ändern

```bash
sudo ./setup.sh config show                         # aktuelle Werte (ohne Secrets)
sudo ./setup.sh config set SCHLÜSSEL=WERT …         # ändern und Stack neu bereitstellen
sudo ./setup.sh config                              # Dialog; Enter übernimmt den aktuellen Wert
```

Mit `config set` änderbar: `BASE_URL`, `TLS_MODE`, `ACME_EMAIL`, `UPDATE_CHANNEL`,
`UPDATE_CHECK_ENABLED`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_FROM`, `SMTP_SECURITY`,
`ENTRA_TENANT_ID`, `ENTRA_CLIENT_ID`, `BACKUP_CRON`, `BACKUP_RETENTION_DAILY`,
`BACKUP_RETENTION_WEEKLY`, `BACKUP_AGE_RECIPIENTS`, `AUDIT_RETENTION_DAYS`, `LOG_LEVEL`,
`TRUST_PROXY_HOPS`, `APP_REPLICAS`. Secrets (SMTP-Passwort, Zertifikat, Entra-Client-Secret)
nimmt nur der Dialog an – als Datei über `IPAM_*_FILE`, nie als Wert. Ändert sich ein Secret, legt
`setup.sh` alle Secrets unter einer neuen Version an, stellt den Stack um und entfernt die alten.

Einstellungen der Anwendung selbst – 2FA-Pflicht für Betreiber-Konten oder einzelne Kunden,
Entra ID – stehen in der Oberfläche unter _Administration_.

## Notfallzugang

Ist kein Administrator mehr anmeldbar (Passwort vergessen, 2FA-Gerät verloren, Entra gestört):

```bash
sudo ./setup.sh reset-admin --email admin@example.com
```

erzeugt einen neuen Einmal-Link für dieses lokale Konto, gibt ihm wieder die Rolle Superadmin und
reaktiviert es, falls es deaktiviert war. Existiert das Konto nicht, wird es angelegt. Sessions und
2FA bleiben unberührt; ein verlorenes TOTP-Gerät setzt danach ein Superadmin in der
Benutzerverwaltung zurück.

## Troubleshooting

Erste Anlaufstellen:

```bash
sudo ./setup.sh status                           # Version, Dienste, Health, letztes Backup
docker stack services ipam                       # laufen alle Dienste (REPLICAS 1/1)?
docker service logs --tail 200 ipam_app          # Logs: ipam_app, ipam_proxy, ipam_mariadb,
                                                 #       ipam_updater, ipam_backup
ls -t /opt/zorma-ipam/state/jobs/ | head         # Journale der letzten Jobs (*.jsonl)
```

Fehlermeldungen der Oberfläche nennen eine **Referenz** (Request-ID). Dieselbe ID steht in den
Logs der App und im Audit-Log: `docker service logs ipam_app 2>&1 | grep <referenz>`.

| Beobachtung                                            | Ursache und Maßnahme                                                                                                                                                                                                                      |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `setup.sh` bricht mit Exit 3 ab („Port 80 ist belegt“) | Ein anderer Webserver belegt den Port. Stoppen – oder hinter einem Proxy mit `TLS_MODE=off` betreiben.                                                                                                                                    |
| Exit 4, „Manifest abgelehnt“                           | Signatur, Kanal oder Versionspfad passen nicht; es wurde nichts verändert. `setup.sh` neu aus dem Release laden; bei Sprüngen über mehrere Versionen den Hinweis auf die Zwischenversion beachten.                                        |
| Exit 5, „ein anderer Job läuft“                        | Ein Update oder Backup läuft noch: `setup.sh status`. Bleibt die Sperre nach einem Absturz stehen, das letzte Journal unter `state/jobs/` prüfen und den Job dort zu Ende verfolgen.                                                      |
| Exit 6 nach einem Update                               | Das Update ist gescheitert und wurde zurückgerollt; die Vorversion läuft. Ursache steht im Journal (`state/jobs/<job>.jsonl`), meist Plattenplatz, Registry oder eine Migration.                                                          |
| Exit 7                                                 | Update **und** Rollback gescheitert. Journal lesen, dann `setup.sh restore backups/<pre-update-backup>` – das Backup entstand unmittelbar vor dem Update.                                                                                 |
| Zertifikat wird nicht ausgestellt (`acme`)             | DNS zeigt nicht auf den Server oder 80/443 sind von außen nicht erreichbar. `docker service logs ipam_proxy` nennt den Grund.                                                                                                             |
| Browser meldet „csrf_failed“ / Formulare schlagen fehl | `BASE_URL` stimmt nicht mit der aufgerufenen Adresse überein (Domain, `https`). Mit `setup.sh config show` prüfen; hinter einem Proxy muss dieser den Host-Header durchreichen.                                                           |
| Alle Schreibzugriffe werden abgelehnt (Wartungsmodus)  | Ein Update, Rollback oder Restore läuft: `setup.sh status`. Der Modus endet mit dem Job – auch wenn dieser fehlschlägt. Bleibt er nach Exit 7 bestehen, das Journal lesen und mit `setup.sh restore` den Stand vor dem Update herstellen. |
| „Der Updater-Dienst ist nicht erreichbar“              | `docker service ps ipam_updater`. Updates und Backups funktionieren weiterhin über `setup.sh`.                                                                                                                                            |
| Anmeldung mit Microsoft endet auf „Kein Zugriff“       | Kein Mapping greift und keine Standardrolle ist gesetzt, oder die App-Rolle ist dem Benutzer nicht zugewiesen. Mapping-Wert und Zuweisung in Entra vergleichen.                                                                           |
| Anmeldung mit Microsoft: Fehler `redirect_uri`         | Die Umleitungs-URI in Entra stimmt nicht exakt mit der auf _Anmeldung (Entra ID)_ angezeigten überein.                                                                                                                                    |
| Microsoft-Anmeldung funktioniert plötzlich nicht mehr  | Client-Secret abgelaufen. Neues Secret in Entra erzeugen und in der Oberfläche eintragen. Bis dahin über das lokale Konto anmelden.                                                                                                       |
| Es kommen keine Mails an                               | `SMTP_SECURITY` und Port passen nicht zusammen, oder Absender wird vom Server abgelehnt. `docker service logs ipam_app 2>&1 \| grep -i smtp`.                                                                                             |
| Zu viele Fehlversuche, Konto vorübergehend gesperrt    | Die Sperre endet von selbst (nie dauerhaft). Für Administratoren hilft sofort `setup.sh reset-admin`.                                                                                                                                     |
| Datenträger läuft voll                                 | `BACKUP_RETENTION_*` senken und alte Dateien in `backups/` auslagern; `docker image prune` entfernt Images alter Versionen.                                                                                                               |

Hilft das nicht weiter: `setup.sh status`, das Journal des betroffenen Jobs und die Logs von
`ipam_app` und `ipam_updater` zusammenstellen – Secrets stehen in keiner dieser Ausgaben – und ein
Issue unter <https://github.com/getZorma/ipam/issues> anlegen.
