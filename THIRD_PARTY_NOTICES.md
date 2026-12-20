# Hinweise zu Bestandteilen Dritter

Zorma IPAM steht unter der AGPL-3.0-or-later (siehe [LICENSE](LICENSE)). Diese Datei nennt
Bestandteile Dritter, die **im Repository selbst** liegen und mit der Anwendung ausgeliefert
werden. Die Lizenzen der npm-Abhängigkeiten stehen in den jeweiligen Paketen unter
`node_modules/` und in der SBOM, die jeder Release als Asset beiliegt.

## Passwort-Sperrliste (SecLists)

- **Datei:** `scripts/data/password-blocklist.txt.gz` – die 100 000 häufigsten Passwörter, für
  die Passwort-Richtlinie (`src/server/auth/password-blocklist.ts`, `scripts/create-admin.mjs`).
- **Quelle:** [SecLists](https://github.com/danielmiessler/SecLists), Datei
  `Passwords/Common-Credentials/xato-net-10-million-passwords-100000.txt` (früher
  `10-million-password-list-top-100000.txt`), Commit
  `c205c36a445bff37f8e58a9ec829105cd4975c58`, SHA-256 der Quelldatei
  `1472aafa2561df5e3293aee252aee3ca660c12b399a283cf808bb01b39be388b`.
- **Änderungen:** in Kleinbuchstaben umgewandelt, Duplikate und Leerzeilen entfernt, sortiert,
  mit gzip gepackt (96 517 Einträge). Erzeugt mit `scripts/ci/build-password-blocklist.mjs`.
- **Lizenz:** MIT

```
MIT License

Copyright (c) 2018 Daniel Miessler

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
