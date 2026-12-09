# Pocket Cricket gateway + PWA in one image (works on Railway, Render, Fly.io or any Docker host).
# NOTE: not built in the delivery environment (no Docker there) — see docs/TEST_REPORT.md.
# No VOLUME instruction: Railway rejects it, and the gateway keeps no data when HTTPS_MODE=off.
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY client/package.json client/
COPY server/package.json server/
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build

FROM node:22-bookworm-slim
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8443 DATA_DIR=/data STATIC_DIR=/app/client/dist
WORKDIR /app
COPY --from=build /app/package.json /app/package-lock.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/server/package.json ./server/
COPY --from=build /app/server/dist ./server/dist
COPY --from=build /app/client/dist ./client/dist
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 8443
CMD ["node", "server/dist/index.js"]
