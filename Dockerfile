# Multi-stage slim image for Z-machine IF Remix MCP server on Google Cloud Run
FROM node:24-slim AS builder

WORKDIR /app

COPY engine/package.json engine/package-lock.json /app/engine/
RUN npm --prefix /app/engine ci

COPY engine/tsconfig.json engine/tsconfig.build.json /app/engine/
COPY engine/src /app/engine/src
RUN npm --prefix /app/engine run build

FROM node:24-slim AS runtime

WORKDIR /app

COPY engine/package.json engine/package-lock.json /app/engine/
RUN npm --prefix /app/engine ci --omit=dev && \
    mkdir -p /data && \
    chown -R node:node /data /app

COPY --from=builder --chown=node:node /app/engine/dist /app/engine/dist
COPY --chown=node:node experiments/vm-checkpoint/lib /app/experiments/vm-checkpoint/lib
COPY --chown=node:node experiments/vm-io/glksim.js /app/experiments/vm-io/glksim.js
COPY --chown=node:node experiments/vm-io/adapters/ifvms-adapter.js /app/experiments/vm-io/adapters/ifvms-adapter.js
COPY --chown=node:node experiments/vm-io/vendor/ifvms /app/experiments/vm-io/vendor/ifvms
COPY --chown=node:node tests/fixtures/zmachine/fixture.z5 tests/fixtures/zmachine/README.md /app/tests/fixtures/zmachine/
COPY --chown=node:node tests/fixtures/zmachine/lib /app/tests/fixtures/zmachine/lib

USER node

ENV NODE_ENV=production
ENV LISTEN_HOST=0.0.0.0
ENV PORT=8080
ENV CONFIG_PATH=/etc/zmachine/config.json

EXPOSE 8080

CMD ["sh", "-c", "exec node /app/engine/dist/mcp/start.js \"${CONFIG_PATH:-/etc/zmachine/config.json}\""]
