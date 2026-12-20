# Releases bauen und signieren

Für Maintainer des Repositories `getZorma/ipam`. Dieses Dokument beschreibt die einmalige
Einrichtung (Schlüssel, GitHub-Environments, Branch-Schutz) und den Ablauf eines Releases.
Die Pipeline selbst steht in `.github/workflows/{ci,release,promote,upgrade-test}.yml`, die
Release-CLI in `scripts/ci/release.ts`.

## Überblick

Ein Release besteht aus zwei Multi-Arch-Images (`ghcr.io/getzorma/ipam-app`,
`ghcr.io/getzorma/ipam-updater`) und einem **Manifest** `release.json`, das alle Images per
`@sha256:`-Digest festlegt. Das Manifest wird mit **Ed25519** signiert (`release.json.sig`).
`setup.sh` und `ipamctl` installieren nur Manifeste, deren Signatur zu einem der öffentlichen
Schlüssel passt, die **in `setup.sh` und im Updater-Image eingebettet** sind. Wer den privaten
Schlüssel hat, kann also Updates an alle Installationen ausliefern – entsprechend ist er
geschützt:

| Was                          | Wo                                                                                                            | Wer kommt heran                                             |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Privater Schlüssel (primär)  | Secret `RELEASE_SIGNING_KEY` im Environment `release-signing`                                                 | nur der Job „Manifest erzeugen und signieren“ nach Freigabe |
| Privater Schlüssel (Reserve) | offline, nie in GitHub                                                                                        | zwei benannte Personen                                      |
| Öffentliche Schlüssel        | Repository-Variable `RELEASE_PUBLIC_KEYS`; die Pipeline bettet sie in `setup.sh` und in das Updater-Image ein | öffentlich                                                  |

Kanäle: Der Tag `vX.Y.Z-beta.N` veröffentlicht in den Kanal **beta**, `vX.Y.Z` in **stable**. Die
Kanal-Indizes (`stable.json`, `beta.json`) liegen als Assets im Release `channels`.

## Einmalige Einrichtung

### 1. Schlüssel erzeugen

Auf einem vertrauenswürdigen Rechner, nicht in CI. Es werden **zwei** Schlüsselpaare erzeugt: der
Primärschlüssel für die Pipeline und ein Reserve-Schlüssel, der offline bleibt.

```bash
umask 077

# Primärschlüssel
openssl genpkey -algorithm ed25519 -out release-primary.pem
# Reserve-Schlüssel
openssl genpkey -algorithm ed25519 -out release-offline.pem
```

Daraus die Werte ableiten:

```bash
# Privater Schlüssel für das GitHub-Secret: PKCS#8 als DER, Base64 in einer Zeile
openssl pkey -in release-primary.pem -outform DER | base64 -w0

# Öffentlicher Schlüssel: die letzten 32 Byte des SPKI-DER, Base64 (44 Zeichen, endet auf „=“)
openssl pkey -in release-primary.pem -pubout -outform DER | tail -c 32 | base64
openssl pkey -in release-offline.pem -pubout -outform DER | tail -c 32 | base64
```

Ein Ed25519-SPKI ist 44 Byte lang: 12 Byte Präfix und danach die 32 Byte des Schlüssels – deshalb
genügt `tail -c 32`. Die Release-CLI akzeptiert als Secret auch die PEM-Datei unverändert
(`-----BEGIN PRIVATE KEY-----`); die Base64-Form vermeidet Probleme mit Zeilenumbrüchen.

Gegenprobe – der aus dem Secret abgeleitete öffentliche Schlüssel muss dem oben berechneten
entsprechen:

```bash
RELEASE_SIGNING_KEY="$(openssl pkey -in release-primary.pem -outform DER | base64 -w0)" \
  pnpm exec tsx scripts/ci/release.ts pubkey
```

**Aufbewahrung:**

- `release-primary.pem` nach dem Eintragen des Secrets in einen Passwort-Tresor legen und von der
  Platte löschen (`shred -u`).
- `release-offline.pem` kommt **nie** in GitHub oder auf einen vernetzten Rechner: verschlüsselt
  auf zwei getrennte Datenträger, an zwei Orten, mit zwei benannten Verantwortlichen. Er dient
  ausschließlich dazu, nach Verlust oder Kompromittierung des Primärschlüssels ein Release zu
  signieren, das einen neuen Schlüsselsatz ausrollt.

### 2. Öffentliche Schlüssel hinterlegen

Die öffentlichen Schlüssel stehen an **einer** Stelle: in der Repository-Variable
`RELEASE_PUBLIC_KEYS` (siehe [Repository-Variablen](#4-repository-variablen)), als JSON-Array mit
frei wählbaren `id`s – sinnvoll mit Jahr und Zweck:

```json
[
  { "id": "2026-primary", "key": "<44 Zeichen Base64>" },
  { "id": "2026-offline", "key": "<44 Zeichen Base64>" }
]
```

Im Repository selbst stehen nur Platzhalter: `updater/keys/trusted-keys.json` ist leer, und der
Block `EMBEDDED_KEYS` in `setup.sh` enthält `PLACEHOLDER-…`-Einträge, die `setup.sh` ignoriert.
Bei jedem Release trägt der Job **„Release-Schlüssel einbetten“** die Variable ein, bevor
irgendetwas gebaut wird:

```text
scripts/ci/embed-release-keys.sh
  ├─ prüft RELEASE_PUBLIC_KEYS (Form, eindeutige IDs, kein privater Schlüssel)
  ├─ schreibt updater/keys/trusted-keys.json   → wird in ipamctl und das Updater-Image eingebettet
  └─ deploy/embed-keys.sh                      → schreibt den Block EMBEDDED_KEYS in setup.sh
```

Das so erzeugte `setup.sh` wird samt Prüfsumme (`setup.sh.sha256`) Asset des Releases – von dort
lädt es die Installationsanleitung. `setup.sh` und `ipamctl` prüfen unabhängig voneinander gegen
denselben Schlüsselsatz. Fehlt die Variable oder bleiben Platzhalter stehen, bricht der Workflow
ab: Ein Release ohne Schlüssel ließe sich nirgends installieren.

Lokal lässt sich derselbe Schritt nachstellen (verändert `setup.sh` und `trusted-keys.json` im
Arbeitsverzeichnis – nicht committen):

```bash
RELEASE_PUBLIC_KEYS='[{"id":"2026-primary","key":"…"},{"id":"2026-offline","key":"…"}]' \
  scripts/ci/embed-release-keys.sh
git checkout -- setup.sh updater/keys/trusted-keys.json     # danach zurücksetzen
```

### 3. GitHub-Environments

Unter _Settings → Environments_ zwei Environments anlegen:

**`release-signing`** – hier liegt der private Schlüssel.

| Einstellung                  | Wert                                                                 |
| ---------------------------- | -------------------------------------------------------------------- |
| Required reviewers           | mindestens zwei Maintainer; „Prevent self-review“ aktivieren         |
| Deployment branches and tags | _Selected branches and tags_ → Tag-Regeln `v*.*.*` (keine Branches)  |
| Environment secret           | `RELEASE_SIGNING_KEY` = Base64-DER des Primärschlüssels (siehe oben) |

Das Secret gehört **nur** in dieses Environment – nicht in die Repository- oder
Organisations-Secrets. So erhält ausschließlich der Signier-Job den Schlüssel, und erst nachdem
ein Reviewer den Lauf freigegeben hat.

**`release-promotion`** – Freigabe der Beförderung beta → stable.

| Einstellung        | Wert                                                    |
| ------------------ | ------------------------------------------------------- |
| Required reviewers | die Personen, die ein stabiles Release freigeben dürfen |
| Secrets            | keine                                                   |

### 4. Repository-Variablen

Unter _Settings → Secrets and variables → Actions → Variables_:

| Variable               | Wert                                                                                                           |
| ---------------------- | -------------------------------------------------------------------------------------------------------------- |
| `RELEASE_PUBLIC_KEYS`  | JSON-**Array** der öffentlichen Schlüssel: `[{"id":"2026-primary","key":"…"},{"id":"2026-offline","key":"…"}]` |
| `MIN_UPGRADE_FROM`     | optional: älteste Version, von der direkt aktualisiert werden darf (z. B. `1.2.0`); leer = keine Schranke      |
| `UPGRADE_TEST_ENABLED` | `true`, sobald der Upgrade-Test N-1 → N laufen soll (ab dem zweiten stabilen Release)                          |

`RELEASE_PUBLIC_KEYS` ist bewusst eine Variable und kein Secret – sie enthält nur öffentliche
Schlüssel. Der Workflow bettet sie vor dem Bauen ein (siehe oben) und prüft damit direkt nach dem
Signieren, dass die Signatur zu einem dieser Schlüssel passt. Das Skript lehnt die Variable ab,
wenn sie versehentlich einen privaten Schlüssel enthält.

### 5. Branch-Schutz

Unter _Settings → Rules → Rulesets_ (oder _Branches → Branch protection_) für `main`:

- Pull Request vor dem Merge verlangen, mindestens eine Freigabe
- **Require status checks to pass** → genau eine Pflicht-Prüfung: **`CI bestanden`** (Job `ci-ok`
  im Workflow `CI`). Sie fasst alle anderen Jobs zusammen – übersprungene zählen als bestanden,
  fehlgeschlagene und abgebrochene nicht. Einzelne Jobs nicht zusätzlich als Pflicht eintragen,
  sonst blockieren pfadabhängig übersprungene Jobs den Merge.
- „Require branches to be up to date“ aktivieren
- Force-Pushes und Löschen verbieten

Zusätzlich eine **Tag-Regel** für `v*`: Erstellen nur für Maintainer, Ändern und Löschen verboten
– ein veröffentlichter Tag darf nie auf einen anderen Commit zeigen.

## Ein Release veröffentlichen

### 1. Changelog

`CHANGELOG.md` bekommt einen Abschnitt für die Version; ohne ihn bricht der Workflow ab:

```markdown
## [1.4.0] – 2027-02-01

- Neue Rasteransicht für /22-Netze.
- [security] Session-Cookies nach Passwortwechsel ungültig.
```

Ein Eintrag, der mit `- [security]` beginnt, kennzeichnet das Release als **Sicherheitsupdate**
(Kennzeichen im Web-Updater und in `setup.sh update`).

Der Abschnitt muss exakt zur Version des Tags passen – auch bei Betas: Für `v1.4.0-beta.1` heißt
er `## [1.4.0-beta.1] – …`, der Abschnitt `## [1.4.0]` allein genügt dafür nicht.

### 2. Beta taggen

```bash
git switch main && git pull
git tag -a v1.4.0-beta.1 -m "v1.4.0-beta.1"
git push origin v1.4.0-beta.1
```

Der Workflow **Release** läuft an:

1. **CI** – die vollständige Pipeline für genau diesen Commit.
2. **Release-Schlüssel einbetten** – `RELEASE_PUBLIC_KEYS` → `trusted-keys.json` und `setup.sh`
   (mit Prüfsumme); alle folgenden Jobs arbeiten mit diesem Stand.
3. **Images** – `ipam-app` und `ipam-updater` für `amd64` und `arm64`, mit SBOM, Provenance und
   Trivy-Scan.
4. **Manifest erzeugen und signieren** – wartet auf die Freigabe im Environment
   `release-signing`. Vor der Freigabe prüfen: Stimmen Tag und Commit, ist die CI grün? Danach
   erzeugt der Job `release.json` (Digests, Schemaversion, `reversible`/`contract` aus den
   Migrationen, Changelog), signiert es und prüft die Signatur zweimal – mit
   `RELEASE_PUBLIC_KEYS` und mit `ipamctl verify-manifest` gegen die eingebetteten Schlüssel.
5. **GitHub-Release und Kanal-Index** – legt das Release mit `release.json`, `release.json.sig`,
   den SBOMs, `setup.sh` und `setup.sh.sha256` an (Beta als Pre-Release) und trägt die Version in
   `beta.json` des Releases `channels` ein.
6. **Upgrade-Test** N-1 → N, sofern `UPGRADE_TEST_ENABLED=true`.

Installationen im Kanal `beta` sehen die Version danach im Web-Updater bzw. mit `setup.sh update`.

### 3. Beta → stable befördern

Ein stabiles Release ist ein **eigener Build** derselben Quellen – die App meldet ihre Version im
Health-Endpunkt, und der Updater prüft nach dem Deploy genau diese Version; Beta-Images lassen
sich deshalb nicht umetikettieren.

1. `CHANGELOG.md` um den Abschnitt `## [1.4.0] – …` ergänzen, mergen und eine weitere Beta von
   diesem Commit taggen – befördert wird immer der Commit eines Beta-Tags.
2. _Actions → Promote beta to stable → Run workflow_, `beta_tag` = `v1.4.0-beta.2`.
3. Der Workflow prüft den Beta-Tag, lässt (falls aktiviert) den Upgrade-Test laufen und wartet auf
   die Freigabe im Environment **`release-promotion`**.
4. Nach der Freigabe setzt er den Tag `v1.4.0` auf denselben Commit und startet den
   Release-Workflow dafür – inklusive erneuter Freigabe in `release-signing`.

Einen stabilen Tag direkt zu pushen (`git push origin v1.4.0`) funktioniert technisch ebenfalls,
umgeht aber die Beta-Phase und die Freigabe in `release-promotion`.

### 4. Nach dem Release

- Im Release prüfen: `release.json`, `release.json.sig`, SBOMs, `setup.sh` und
  `setup.sh.sha256` sind vorhanden; der Block `EMBEDDED_KEYS` im heruntergeladenen `setup.sh`
  nennt die echten Schlüssel-IDs, keine Platzhalter.
- Signatur von außen gegenprüfen:

  ```bash
  gh release download v1.4.0 --pattern 'release.json*'
  echo '[{"id":"2026-primary","key":"…"}]' > public-keys.json
  pnpm exec tsx scripts/ci/release.ts verify \
    --manifest release.json --signature release.json.sig --keys public-keys.json
  ```

- Auf einer Testinstallation `sudo ./setup.sh update` ausführen.

## Besondere Releases

**Schema-Änderungen.** Migrationen folgen der Expand/Contract-Regel; der CI-Job
„Migrations-Lint“ prüft sie. Enthält ein Release eine Contract-Migration (Spalte oder Tabelle
entfernt), setzt die Pipeline im Manifest `contract: true`. Solche Releases sind nur über das
Pre-Update-Backup rückrollbar und werden in Updater und `setup.sh` so gekennzeichnet – im
Changelog darauf hinweisen.

**Zwischenversionen.** Verlangt ein Release, dass vorher eine bestimmte Version installiert war
(etwa weil eine Contract-Migration die Expand-Migration des Vorgängers voraussetzt), die Variable
`MIN_UPGRADE_FROM` vor dem Taggen setzen. `setup.sh` und der Web-Updater führen ältere
Installationen dann zuerst auf die Zwischenversion.

**Images von Caddy und MariaDB.** `scripts/ci/release-config.json` nennt die Tags der offiziellen
Images; der Release löst sie zu Digests auf. Ein Wechsel (z. B. MariaDB 11.8 → 12.x) ist eine
bewusste Änderung dieser Datei per Pull Request.

## Schlüssel wechseln

**Planmäßig** (z. B. jährlich):

1. Neues Schlüsselpaar erzeugen und den öffentlichen Schlüssel **zusätzlich** in
   `RELEASE_PUBLIC_KEYS` eintragen (die Variable enthält dann alt, neu und Reserve).
2. Ein Release veröffentlichen, das noch mit dem **alten** Schlüssel signiert ist – es bringt den
   neuen Schlüssel in `setup.sh` und im Updater-Image auf alle Installationen.
3. Erst danach `RELEASE_SIGNING_KEY` im Environment auf den neuen Schlüssel umstellen.
4. Den alten öffentlichen Schlüssel ein bis zwei Releases später aus `RELEASE_PUBLIC_KEYS`
   entfernen.

Installationen, die das Übergangs-Release überspringen, kennen den neuen Schlüssel nicht und
lehnen spätere Releases ab (Exit 4). Deshalb das Übergangs-Release als `MIN_UPGRADE_FROM` für die
folgenden setzen.

**Bei Verlust oder Kompromittierung des Primärschlüssels:**

1. `RELEASE_SIGNING_KEY` sofort aus dem Environment löschen und die Tag-Regel schärfen (keine
   neuen Tags).
2. Neues Primärpaar erzeugen; in `RELEASE_PUBLIC_KEYS` den kompromittierten öffentlichen
   Schlüssel entfernen und den neuen eintragen. Der Reserve-Schlüssel bleibt stehen.
3. Dieses Release **von Hand mit dem Reserve-Schlüssel** signieren. Die Pipeline baut die Images
   wie üblich und bleibt dann am Signier-Job stehen (kein Secret). Das Manifest entsteht deshalb
   lokal aus den Digests des Laufs:

   ```bash
   gh run download <run-id> --pattern 'digest-*' --dir digests
   scripts/ci/resolve-external-images.sh \
     "$(cat digests/digest-app/digest-app.txt)" \
     "$(cat digests/digest-updater/digest-updater.txt)" images.json
   # Schemaversion des Vorgängers = Anzahl seiner Migrationen: git ls-tree --name-only vA.B.C drizzle/
   pnpm exec tsx scripts/ci/release.ts manifest --tag vX.Y.Z --images images.json \
     --out release.json --previous-schema-version <n>
   ```

   `release.json` auf den Offline-Rechner bringen, dort signieren und nur die Signatur zurücktragen:

   ```bash
   RELEASE_SIGNING_KEY="$(openssl pkey -in release-offline.pem -outform DER | base64 -w0)" \
     pnpm exec tsx scripts/ci/release.ts sign --manifest release.json --out release.json.sig
   ```

   Danach wie der Job „GitHub-Release und Kanal-Index“ verfahren: `release.ts verify`, dann
   `gh release create vX.Y.Z release.json release.json.sig setup.sh setup.sh.sha256 …` (beide
   Dateien aus dem Artefakt `release-keys` des Laufs – sie tragen bereits den neuen Schlüsselsatz),
   `release.ts index` und die Kanal-Indizes im Release `channels` ersetzen. Die genauen Befehle
   stehen in `.github/workflows/release.yml`.

4. Als Sicherheitsupdate ankündigen. Installationen akzeptieren das Release, weil sie den
   Reserve-Schlüssel kennen; danach vertrauen sie dem neuen Primärschlüssel.
5. Anschließend einen neuen Reserve-Schlüssel erzeugen und mit dem nächsten Release ausrollen.

## Lokal prüfen

```bash
pnpm exec vitest run tests/unit/ci          # Tests der Release-CLI (Manifest, Signatur, Index)
bash deploy/e2e/dind.sh                     # vollständiger Durchlauf in docker:dind:
                                            # zwei signierte Test-Releases, setup.sh install →
                                            # update → rollback → backup → restore
```

`dind.sh` verwendet einen frisch erzeugten Testschlüssel (`IPAM_TRUSTED_KEYS_JSON` beim Bau des
Updater-Images, `IPAM_TRUSTED_KEYS_FILE` für `setup.sh`) – diese beiden Schalter sind nur für
Tests gedacht und haben in Produktions-Builds nichts zu suchen.
