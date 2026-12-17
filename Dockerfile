# Kofa, hosted: the web server plus the organizer's and the demo wallet's Fiber testnet nodes, in one container.
# Everything that must survive a restart (node keys, channel state, the database) lives on the volume at /data.

# 1. Fiber node program, checked against the digest GitHub publishes for the v0.10.1 release.
FROM debian:bookworm-slim AS fnn
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates && rm -rf /var/lib/apt/lists/*
ARG FNN_URL=https://github.com/nervosnetwork/fiber/releases/download/v0.10.1/fnn_v0.10.1-x86_64-linux-portable.tar.gz
ARG FNN_SHA256=a60206ba5f7056ba939cb889c9468f9892f9279c4e735ff3cdd555a692586bd7
RUN curl -fsSL "$FNN_URL" -o /tmp/fnn.tar.gz \
 && echo "$FNN_SHA256  /tmp/fnn.tar.gz" | sha256sum -c - \
 && mkdir /fnn && tar xzf /tmp/fnn.tar.gz -C /fnn \
 && test -x /fnn/fnn && test -f /fnn/config/testnet/config.yml

# 2. Web pages.
FROM node:24-slim AS web
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
# pnpm skips an optional package without failing when its download breaks, and Docker would then keep that bad
# install. Loading the bundler here makes such a build stop at this step, so the next try downloads again.
RUN pnpm install --frozen-lockfile && node -e "import('rolldown')"
COPY . .
RUN pnpm build

# 3. What runs.
FROM node:24-slim
# fnn needs the system's root certificates to reach the CKB testnet over https; the slim image has none.
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile --prod
COPY server ./server
COPY shared ./shared
COPY scripts ./scripts
COPY --from=web /app/dist ./dist
COPY --from=fnn /fnn /opt/fnn
ENV NODE_ENV=production FIBER_BIN=/opt/fnn/fnn FIBER_HOME=/data/fiber DB_FILE=/data/kofa.db
EXPOSE 8787
CMD ["node", "scripts/start.mjs"]
