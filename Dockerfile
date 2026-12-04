# Hugging Face Spaces (Docker SDK) production image for VoxCloud
# Runs as non-root UID 1000 (built-in `node` user) on port 7860
FROM node:22-slim

WORKDIR /app

# Ensure /app is owned by UID 1000 (`node` user required by Hugging Face Spaces)
RUN chown -R node:node /app

USER node

# Copy dependency manifests first for Docker layer caching
COPY --chown=node:node package.json package-lock.json* ./

# Install dependencies (keep devDependencies so Vite build and tsx runtime work reliably;
# --legacy-peer-deps avoids esbuild/vite peer conflicts and react-is satisfies recharts)
RUN npm install --legacy-peer-deps --no-audit --no-fund && \
    npm install --legacy-peer-deps --no-audit --no-fund react-is --no-save

# Copy full application source
COPY --chown=node:node . .

# Build production Vite frontend bundle into /app/dist
RUN npm run build

# Production runtime environment (Hugging Face Spaces exposes port 7860)
ENV NODE_ENV=production \
    PORT=7860 \
    HOST=0.0.0.0

EXPOSE 7860

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 7860) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["npx", "tsx", "server.ts"]
