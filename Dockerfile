# Build stage - builds frontend only (backend uses tsx)
# Using Node 26 (see .nvmrc for version specification)
# NOTE: slim (glibc), not alpine — Vite 8/Rolldown and Tailwind 4/Oxide ship
# native bindings; lockfiles generated on glibc hosts contain only the glibc
# variants (npm optional-deps bug), so an Alpine builder fails with
# "Cannot find native binding ... @rolldown/binding-linux-x64-musl".
# The prod stage stays on Alpine: no native deps are needed at runtime.
FROM node:26-slim AS builder

WORKDIR /app

# Copy all package files first (for better layer caching)
COPY package*.json ./
COPY backend/package*.json ./backend/
COPY frontend/package*.json ./frontend/
COPY packages/shared/package*.json ./packages/shared/

# Install all dependencies using workspaces (single install for all)
# npm ci is faster and ensures exact versions from package-lock.json
RUN npm ci

# Copy frontend source code
COPY frontend/src ./frontend/src
# Static assets (favicon.svg) — Vite copies public/ verbatim into dist/;
# without this the deployed site has no favicon (SPA fallback serves HTML)
COPY frontend/public ./frontend/public
# Shared package source is bundled into the frontend by Vite
COPY packages/shared/src ./packages/shared/src
COPY frontend/index.html ./frontend/
COPY frontend/tsconfig*.json ./frontend/
COPY frontend/vite.config.ts ./frontend/
COPY frontend/postcss.config.js ./frontend/

# Build frontend (outputs to frontend/dist)
RUN npm run build --workspace=frontend

# Production stage
# Using Node 26 (see .nvmrc for version specification)
FROM node:26-alpine

WORKDIR /app

# Install curl for healthcheck
RUN apk add --no-cache curl

# Copy package files
COPY package*.json ./
COPY backend/package*.json ./backend/
COPY packages/shared/package*.json ./packages/shared/

# Install production dependencies (now includes tsx and typescript)
RUN npm ci --omit=dev

# Copy backend TypeScript source (tsx runs it directly, no build needed)
COPY backend/src ./backend/src
COPY backend/tsconfig.json ./backend/
# Shared package source is imported by the backend at runtime (tsx)
COPY packages/shared/src ./packages/shared/src

# Copy built frontend static files
COPY --from=builder /app/frontend/dist ./frontend/dist

# Expose port
EXPOSE 3001

# Health check
HEALTHCHECK --interval=30s --timeout=10s --start-period=10s --retries=3 \
  CMD curl -f http://localhost:3001/api/health || exit 1

# Start the server using tsx (runs TypeScript directly)
CMD ["npx", "tsx", "backend/src/server.ts"]
