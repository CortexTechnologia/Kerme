# ==============================================================================
# Stage 1: Build do Frontend React + Vite + Tailwind (PWA)
# ==============================================================================
FROM node:20-slim AS frontend-builder

WORKDIR /build/frontend

COPY frontend/package*.json ./
RUN npm ci

COPY frontend/ ./
RUN npm run build

# ==============================================================================
# Stage 2: Runtime Unificado Backend Express + Prisma 5.22 + Estáticos SPA
# ==============================================================================
FROM node:20-slim AS runtime

ENV NODE_ENV=production \
    TZ=America/Sao_Paulo

RUN apt-get update -y \
    && apt-get install -y --no-install-recommends openssl ca-certificates curl tzdata \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY prisma ./prisma
RUN npx prisma generate

COPY src ./src
COPY --from=frontend-builder /build/frontend/dist ./public

RUN chown -R node:node /app

USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD curl -fsS http://127.0.0.1:3000/health || exit 1

CMD ["sh", "-c", "npx prisma migrate deploy && exec node src/server.js"]
