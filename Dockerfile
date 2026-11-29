# Official Node.js image, pinned to the digest verified during hosting setup.
ARG NODE_IMAGE=node:24-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530
FROM ${NODE_IMAGE}

ENV NODE_ENV=production \
    CHANNEL_ROOM_HOST=0.0.0.0 \
    CHANNEL_ROOM_PORT=8767
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
    && npm cache clean --force
COPY server.cjs ./
COPY lib/ ./lib/
COPY config/ ./config/
COPY public/ ./public/

USER node
EXPOSE 8767
HEALTHCHECK --interval=30s --timeout=6s --start-period=10s --retries=3 \
    CMD node -e "const host=process.env.CHANNEL_ROOM_PUBLIC_ORIGIN?new URL(process.env.CHANNEL_ROOM_PUBLIC_ORIGIN).host:'127.0.0.1';fetch('http://127.0.0.1:'+(process.env.CHANNEL_ROOM_PORT||8767)+'/api/health',{headers:{Host:host},signal:AbortSignal.timeout(5000)}).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.cjs"]
