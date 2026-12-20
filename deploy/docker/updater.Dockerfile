# syntax=docker/dockerfile:1
#
# Zorma IPAM – Updater-Image (AP-B5; Inhalt von `ipamctl`: AP-B6). Kontext: Repository-Root.
#
#   docker build -f deploy/docker/updater.Dockerfile -t ghcr.io/getzorma/ipam-updater:dev \
#     --build-arg APP_VERSION=1.2.3 .
#
# Ein Image, drei Rollen (Befehl wählt die Rolle, docs/contracts/ipamctl.md):
#   ipamctl serve             Dienst `updater` (HTTP-API im Netz updater_net, mit Docker-Socket)
#   ipamctl backup-scheduler  Dienst `backup` (ohne Docker-Socket, nur Datenbank + backups/)
#   ipamctl <update|…>        einmaliger Swarm-Job `ipam-job-<id>` (setup.sh und Updater-Service)
#
# /bundle enthält die Dateien der Version, die `docker stack deploy` braucht: stack.yml,
# Caddyfile, MariaDB-Konfiguration und -Init-Skripte. Das Manifest pinnt dieses Image per
# Digest und damit auch das Bundle (Plan B §3.3).

ARG NODE_IMAGE=node:26-alpine

# --- ipamctl bauen -------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS build
ARG PNPM_VERSION=12.8.1
ENV CI=true
WORKDIR /src

# hadolint ignore=DL3016
RUN npm install --global --no-audit --no-fund "pnpm@${PNPM_VERSION}"

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY updater/package.json updater/package.json
COPY packages/updater-contract/package.json packages/updater-contract/package.json
RUN --mount=type=cache,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --filter @zorma-ipam/updater...

COPY packages/updater-contract packages/updater-contract
COPY updater updater
RUN pnpm --filter @zorma-ipam/updater build

# --- Laufzeit ------------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS runtime
ARG APP_VERSION=
ARG VCS_REF=
ARG BUILD_DATE=

LABEL org.opencontainers.image.title="Zorma IPAM – Updater" \
      org.opencontainers.image.description="ipamctl und Updater-Service für Zorma IPAM" \
      org.opencontainers.image.source="https://github.com/getZorma/ipam" \
      org.opencontainers.image.licenses="AGPL-3.0-or-later" \
      org.opencontainers.image.version="${APP_VERSION}" \
      org.opencontainers.image.revision="${VCS_REF}" \
      org.opencontainers.image.created="${BUILD_DATE}"

# Docker-CLI (stack/service/secret), MariaDB-Client (Dump, Restore, Wartungsmodus, Rechte),
# zstd (Dumps), age (optionale Verschlüsselung), openssl (Schlüsselprüfung).
# hadolint ignore=DL3018
RUN apk add --no-cache docker-cli mariadb-client zstd age openssl tzdata

COPY --from=build /src/updater/dist/ipamctl.mjs /opt/ipamctl/ipamctl.mjs
# Kein Symlink: Der Direktaufruf-Test in cli.ts vergleicht argv[1] mit import.meta.url.
RUN chmod 0755 /opt/ipamctl/ipamctl.mjs
COPY --chmod=0755 deploy/docker/ipamctl.sh /usr/local/bin/ipamctl

COPY deploy/stack.yml /bundle/stack.yml
COPY deploy/caddy/ /bundle/caddy/
COPY deploy/mariadb/ /bundle/mariadb/
RUN chmod 0755 /bundle/mariadb/sync-grants.sh /bundle/mariadb/init/*.sh \
    && printf '%s\n' "${APP_VERSION}" > /bundle/VERSION

ENV NODE_ENV=production \
    IPAM_HOME=/opt/zorma-ipam \
    DOCKER_CONFIG=/tmp/.docker \
    IPAM_BUNDLE_DIR=/bundle

# Der Updater und die Jobs sprechen mit dem Docker-Socket des Hosts (root-äquivalent); der Dienst
# läuft deshalb als root im Container, aber mit read-only Dateisystem und ohne Capabilities
# (deploy/stack.yml). Der Backup-Dienst bekommt keinen Socket.
# hadolint ignore=DL3002
USER 0:0

ENTRYPOINT ["node", "/opt/ipamctl/ipamctl.mjs"]
CMD ["version"]
