# syntax=docker/dockerfile:1
#
# Zorma IPAM – App-Image (AP-B5). Kontext: Repository-Root.
#
#   docker build -f deploy/docker/app.Dockerfile -t ghcr.io/getzorma/ipam-app:dev \
#     --build-arg APP_VERSION=1.2.3 .
#
# - Next.js `output: standalone`, läuft als non-root (uid 10001) und mit read-only Root-Dateisystem
#   (beschreibbar sind nur /tmp und /app/.next/cache – im Stack als tmpfs).
# - Enthält `drizzle/` und `scripts/` (migrate.mjs, create-admin.mjs, healthcheck.mjs): Der Updater
#   startet die Migration als einmaligen Job mit demselben Image. Die App migriert nie beim Start.
# - Kein Docker-Socket, keine Build-Werkzeuge im Laufzeit-Image.

ARG NODE_IMAGE=node:26-slim

# --- Abhängigkeiten + Build ---------------------------------------------------------------
# Tag steht im ARG-Default oben.
# hadolint ignore=DL3006
FROM ${NODE_IMAGE} AS build
ARG PNPM_VERSION=12.30.1
ENV NEXT_TELEMETRY_DISABLED=1 \
    CI=true
WORKDIR /src

# hadolint ignore=DL3016
RUN npm install --global --no-audit --no-fund "pnpm@${PNPM_VERSION}"

# Nur die Manifeste zuerst: Die Abhängigkeitsschicht bleibt gecacht, solange sie unverändert sind.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY updater/package.json updater/package.json
COPY packages/updater-contract/package.json packages/updater-contract/package.json
RUN --mount=type=cache,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile

COPY . .
# Platzhalter genügen: Der Build wertet keine Konfiguration aus und verbindet sich nicht zur DB.
ENV BASE_URL=http://localhost:3000
RUN pnpm exec next build
# `scripts/create-admin.mjs` braucht @node-rs/argon2 (natives Modul, vom Next-Tracing nur mitgenommen,
# wenn der App-Code es importiert): die passend zur Architektur installierte Kopie bereitstellen.
RUN mkdir /out && cp -a node_modules/.pnpm/@node-rs+argon2* /out/

# --- Laufzeit -----------------------------------------------------------------------------
# Tag steht im ARG-Default oben.
# hadolint ignore=DL3006
FROM ${NODE_IMAGE} AS runtime
# npm wird zur Laufzeit nicht gebraucht und bringt eigene Schwachstellen mit (tar)
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx
ARG APP_VERSION=
ARG VCS_REF=
ARG BUILD_DATE=

LABEL org.opencontainers.image.title="Zorma IPAM – App" \
      org.opencontainers.image.description="IP-Adressverwaltung mit Kundenportal" \
      org.opencontainers.image.source="https://github.com/getZorma/ipam" \
      org.opencontainers.image.licenses="AGPL-3.0-or-later" \
      org.opencontainers.image.version="${APP_VERSION}" \
      org.opencontainers.image.revision="${VCS_REF}" \
      org.opencontainers.image.created="${BUILD_DATE}"

ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    APP_VERSION=${APP_VERSION}

RUN groupadd --system --gid 10001 ipam \
    && useradd --system --uid 10001 --gid ipam --no-create-home --shell /usr/sbin/nologin ipam

WORKDIR /app
COPY --from=build /src/.next/standalone ./
COPY --from=build /src/.next/static ./.next/static
COPY --from=build /src/public ./public
# Migrationen und Betriebsskripte: auch dann vorhanden, wenn das Tracing sie nicht mitnimmt.
COPY --from=build /src/drizzle ./drizzle
COPY --from=build /src/scripts ./scripts
COPY --from=build /out/ ./node_modules/.pnpm/

# `scripts/migrate.mjs` importiert `mysql2`, `scripts/create-admin.mjs` zusätzlich `@node-rs/argon2`.
# Next legt externe Pakete nur unter gehashten Namen in .next/node_modules ab; für die Skripte
# bekommen beide hier einen Link auf die mitgenommene Kopie (pnpm-Layout: Abhängigkeiten liegen
# neben dem Paket). Schlägt der Smoke-Test fehl, hat sich das Tracing geändert – dann scheitert
# der Build, nicht erst die Migration. Ebenso geprüft: die gebündelte Passwort-Sperrliste
# (scripts/data/password-blocklist.txt.gz) ist vorhanden und vollständig.
RUN set -eu; \
    dir=$(find /app/node_modules/.pnpm -maxdepth 1 -type d -name 'mysql2@*' -print -quit); \
    test -n "$dir"; \
    ln -s "${dir}/node_modules/mysql2" /app/node_modules/mysql2; \
    node --input-type=module -e "await import('mysql2/promise')"; \
    argon=$(find /app/node_modules/.pnpm -maxdepth 1 -type d -name '@node-rs+argon2@*' -print -quit); \
    test -n "$argon"; \
    mkdir -p /app/node_modules/@node-rs; \
    ln -s "${argon}/node_modules/@node-rs/argon2" /app/node_modules/@node-rs/argon2; \
    node --input-type=module -e "await import('@node-rs/argon2')"; \
    node --input-type=module -e "const m = await import('/app/scripts/lib/password-blocklist.mjs'); if (m.loadPasswordBlocklist().size < 90000) process.exit(1)"; \
    mkdir -p /app/.next/cache; \
    chown ipam:ipam /app/.next/cache

USER 10001:10001
EXPOSE 3000

HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=3 \
    CMD ["node", "scripts/healthcheck.mjs"]

CMD ["node", "server.js"]
