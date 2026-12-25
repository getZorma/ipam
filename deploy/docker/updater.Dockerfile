# syntax=docker/dockerfile:1
#
# Zorma IPAM – Updater-Image `ghcr.io/getzorma/ipam-updater` (AP-B5 + AP-B6; das einzige
# Dockerfile des Updaters). Build-Kontext: Repository-Root.
#
#   docker build -f deploy/docker/updater.Dockerfile --build-arg APP_VERSION=1.2.3 \
#     -t ghcr.io/getzorma/ipam-updater:1.2.3 .
#
# Ein Image, drei Rollen (der Befehl wählt die Rolle, docs/contracts/ipamctl.md):
#   ipamctl serve             Dienst `updater` (HTTP-API im Netz updater_net, mit Docker-Socket)
#   ipamctl backup-scheduler  Dienst `backup` (ohne Docker-Socket: Dumps, Aufbewahrung, Audit-Löschlauf)
#   ipamctl <update|…>        einmaliger Swarm-Job `ipam-job-<id>` (setup.sh und Updater-Dienst)
#
# Inhalt: ipamctl (ein gebündeltes ESM-Skript), Docker-CLI, mariadb-client, zstd, age, tini und
# `/bundle` mit der Stack-Datei der Version samt Caddyfile und MariaDB-Konfiguration. Das Manifest
# pinnt dieses Image per Digest und damit auch das Bundle (Plan B §3.3).
#
# Läuft als root, weil Dienst und Jobs den Docker-Socket nutzen (er ist ohnehin root-äquivalent);
# der `backup`-Dienst bekommt keinen Socket, ein read-only Wurzel-Dateisystem und keine Capabilities
# (deploy/stack.yml).

ARG NODE_IMAGE=node:26-bookworm-slim
ARG DOCKER_CLI_IMAGE=docker:29-cli

# --- ipamctl bauen -------------------------------------------------------------------------
# Tag steht im ARG-Default oben.
# hadolint ignore=DL3006
FROM ${NODE_IMAGE} AS build
ARG PNPM_VERSION=12.30.1
ENV CI=true
WORKDIR /src
# hadolint ignore=DL3016
RUN npm install --global --no-audit --no-fund "pnpm@${PNPM_VERSION}"
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/updater-contract/package.json packages/updater-contract/
COPY updater/package.json updater/
RUN --mount=type=cache,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --ignore-scripts --filter @zorma-ipam/updater...
COPY packages/updater-contract packages/updater-contract
COPY updater updater
ARG APP_VERSION=0.0.0
# Nur für Test-Builds: eingebettete Schlüssel (updater/keys/trusted-keys.json) ersetzen.
# Release-Builds lassen das leer; zur Laufzeit lässt sich nichts ersetzen.
ARG IPAM_TRUSTED_KEYS_JSON=
WORKDIR /src/updater
RUN IPAM_UPDATER_VERSION="${APP_VERSION}" IPAM_TRUSTED_KEYS_JSON="${IPAM_TRUSTED_KEYS_JSON}" node build.mjs

# Tag steht im ARG-Default oben.
# hadolint ignore=DL3006
FROM ${DOCKER_CLI_IMAGE} AS dockercli

# --- Laufzeit ------------------------------------------------------------------------------
# Tag steht im ARG-Default oben.
# hadolint ignore=DL3006
FROM ${NODE_IMAGE} AS runtime
# npm wird zur Laufzeit nicht gebraucht und bringt eigene Schwachstellen mit (tar)
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx
ARG APP_VERSION=0.0.0
ARG VCS_REF=
ARG BUILD_DATE=

LABEL org.opencontainers.image.title="Zorma IPAM – Updater" \
      org.opencontainers.image.description="ipamctl und Updater-Service für Zorma IPAM" \
      org.opencontainers.image.source="https://github.com/getZorma/ipam" \
      org.opencontainers.image.licenses="AGPL-3.0-or-later" \
      org.opencontainers.image.version="${APP_VERSION}" \
      org.opencontainers.image.revision="${VCS_REF}" \
      org.opencontainers.image.created="${BUILD_DATE}"

# hadolint ignore=DL3008
RUN apt-get update \
 && apt-get install -y --no-install-recommends mariadb-client zstd age tini ca-certificates \
 && rm -rf /var/lib/apt/lists/*
COPY --from=dockercli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=build /src/updater/dist/ipamctl.mjs /opt/ipamctl/ipamctl.mjs
COPY --chmod=0755 deploy/docker/ipamctl.sh /usr/local/bin/ipamctl

# Bundle der Version. STACK_FILE lässt sich für Test-Builds ersetzen (updater/e2e).
ARG STACK_FILE=deploy/stack.yml
COPY ${STACK_FILE} /bundle/stack.yml
COPY deploy/caddy/ /bundle/caddy/
COPY --chmod=0755 deploy/mariadb/ /bundle/mariadb/
RUN printf '%s\n' "${APP_VERSION}" > /bundle/VERSION

ENV NODE_ENV=production \
    IPAM_HOME=/opt/zorma-ipam \
    IPAM_BUNDLE_DIR=/bundle \
    DOCKER_CONFIG=/tmp/.docker

# hadolint ignore=DL3002
USER 0:0
ENTRYPOINT ["/usr/bin/tini", "--", "ipamctl"]
CMD ["serve"]
