# syntax=docker/dockerfile:1
FROM node:20-alpine

# tiny image, no build tools needed
WORKDIR /app

# Only copy manifest first for better layer caching
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund || true

COPY index.js ./

# Non-root
RUN addgroup -S bridge && adduser -S bridge -G bridge
USER bridge

# Discovery + game + fallback (host networking recommended, but exposed for docs)
EXPOSE 19132/udp
EXPOSE 19150/udp

ENV NODE_ENV=production

# Simple healthcheck: node is alive
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD pgrep -x node > /dev/null || exit 1

CMD ["node", "index.js"]
