# Attrappe des App-Images für den E2E-Test: echtes scripts/migrate.mjs + drizzle/, dazu ein
# minimaler Health-Server nach healthReadySchema. Build-Kontext: Repository-Root.
FROM node:26-bookworm-slim
WORKDIR /app
RUN npm init -y >/dev/null && npm install --no-fund --no-audit mysql2@3
COPY scripts/migrate.mjs scripts/migrate.mjs
COPY scripts/lib scripts/lib
COPY drizzle drizzle
COPY updater/e2e/fake-app/server.mjs server.mjs
COPY updater/e2e/fake-app/fail-migrate.mjs scripts/fail-migrate.mjs
ARG APP_VERSION=1.0.0
ARG APP_HEALTHY=1
ARG FAIL_MIGRATE=0
# Fehlerfall: Migration verändert das Schema teilweise und scheitert dann (Exit 1).
RUN if [ "$FAIL_MIGRATE" = "1" ]; then mv scripts/fail-migrate.mjs scripts/migrate.mjs; fi
ENV APP_VERSION=${APP_VERSION} APP_HEALTHY=${APP_HEALTHY}
CMD ["node", "server.mjs"]
