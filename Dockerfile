# StockPulse server (alerts, push, live quotes, AI summaries) as one small container.
# Build:  docker build -t stockpulse-server .
# Run:    docker run -d --restart unless-stopped -p 8787:8787 --env-file server/.env \
#           -v stockpulse-data:/data stockpulse-server
# Node runs the TypeScript directly; the only package is ws (WebSockets) for live prices.
FROM node:24-alpine

WORKDIR /app
ENV NODE_ENV=production \
    PORT=8787 \
    DATA_FILE=/data/data.json \
    WEB_PROXY=off

COPY package.json ./
COPY server/package.json server/package-lock.json server/
RUN cd server && npm ci --omit=dev && npm cache clean --force
COPY tests/register.mjs tests/register.mjs
COPY server server
COPY src/api.ts src/alertsEngine.ts src/briefing.ts src/indicators.ts src/

RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD wget -qO- http://127.0.0.1:8787/health >/dev/null || exit 1

CMD ["node", "--import", "./tests/register.mjs", "--experimental-strip-types", "--no-warnings", "server/index.ts"]
