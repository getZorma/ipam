# syntax=docker/dockerfile:1
#
# Updater-Image `ghcr.io/getzorma/ipam-updater` (AP-B6; Abstimmung mit AP-B5 über
# updater/README.md → „Vertrag mit dem Stack“). Build-Kontext ist das Repository-Root:
#
#   docker build -f updater/Dockerfile \
#     --build-arg IPAM_UPDATER_VERSION=1.3.0 \
#     --build-arg STACK_FILE=deploy/stack.yml \
#     -t ghcr.io/getzorma/ipam-updater:1.3.0 .
#
# Inhalt: ipamctl (ein gebündeltes ESM-Skript), Docker-CLI, mariadb-client, zstd, age, tini
# und die Stack-Datei der Version unter /bundle/stack.yml. Läuft als root, weil der Dienst den
# Docker-Socket nutzt (der Socket ist ohnehin root-äquivalent); der `backup`-Dienst bekommt
# keinen Socket.

ARG NODE_IMAGE=node:26-bookworm-slim
ARG DOCKER_CLI_IMAGE=docker:29-cli

FROM ${NODE_IMAGE} AS build
WORKDIR /src
RUN npm install -g pnpm@12.8.1 --no-fund --no-audit
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/updater-contract/package.json packages/updater-contract/
COPY updater/package.json updater/
RUN pnpm install --frozen-lockfile --ignore-scripts --filter @zorma-ipam/updater...
COPY packages/updater-contract packages/updater-contract
COPY updater updater
ARG IPAM_UPDATER_VERSION=0.0.0
# Nur für Test-Builds: eingebettete Schlüssel ersetzen (Release-Builds lassen das leer).
ARG IPAM_TRUSTED_KEYS_JSON=
RUN cd updater && IPAM_UPDATER_VERSION="${IPAM_UPDATER_VERSION}" IPAM_TRUSTED_KEYS_JSON="${IPAM_TRUSTED_KEYS_JSON}" node build.mjs

FROM ${DOCKER_CLI_IMAGE} AS dockercli

FROM ${NODE_IMAGE}
ARG IPAM_UPDATER_VERSION=0.0.0
LABEL org.opencontainers.image.title="Zorma IPAM Updater" \
      org.opencontainers.image.source="https://github.com/getZorma/ipam" \
      org.opencontainers.image.licenses="AGPL-3.0-or-later" \
      org.opencontainers.image.version="${IPAM_UPDATER_VERSION}"
RUN apt-get update \
 && apt-get install -y --no-install-recommends mariadb-client zstd age tini ca-certificates \
 && rm -rf /var/lib/apt/lists/*
COPY --from=dockercli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=build /src/updater/dist/ipamctl.mjs /opt/ipamctl/ipamctl.mjs
RUN printf '#!/bin/sh\nexec node /opt/ipamctl/ipamctl.mjs "$@"\n' > /usr/local/bin/ipamctl \
 && chmod 0755 /usr/local/bin/ipamctl
ARG STACK_FILE=deploy/stack.yml
COPY ${STACK_FILE} /bundle/stack.yml
ENV NODE_ENV=production \
    IPAM_HOME=/opt/zorma-ipam \
    IPAM_BUNDLE_DIR=/bundle
ENTRYPOINT ["/usr/bin/tini", "--", "ipamctl"]
CMD ["serve"]
