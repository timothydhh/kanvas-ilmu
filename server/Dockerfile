# syntax=docker/dockerfile:1
# API server image. Build from the REPO ROOT: the server imports src/shared/ from there.
#   docker build -f server/Dockerfile --build-arg GIT_SHA=$(git rev-parse HEAD) -t knot-server .
# Fly builds it the same way (fly.toml at the root points here). See docs/deploy.md.

# --- build: install everything, bundle server + src/shared into dist/index.js ---
FROM node:22-alpine AS build
WORKDIR /app/server
COPY server/package.json server/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY src/shared /app/src/shared
COPY server/ ./
RUN npm run build

# --- runtime: Node + the bundle (dependencies are inside it, except pdfjs-dist, see build.mjs) ---
FROM node:22-alpine
# LibreOffice turns uploaded slides into PDFs so their pages can be shown as images (#186); fonts so they render.
RUN apk add --no-cache libreoffice-impress libreoffice-writer font-noto font-dejavu font-liberation
ENV NODE_ENV=production \
    PORT=8080 \
    SOFFICE_PATH=soffice
WORKDIR /app
COPY --from=build --chown=node:node /app/server/dist ./dist
COPY --from=build --chown=node:node /app/server/node_modules/pdfjs-dist ./node_modules/pdfjs-dist
# Native canvas for drawing PDF pages; npm installed the musl build in the build stage.
COPY --from=build --chown=node:node /app/server/node_modules/@napi-rs ./node_modules/@napi-rs
USER node
EXPOSE 8080
# Last, so a new commit doesn't invalidate the layers above. Reported by GET /health.
ARG GIT_SHA=unknown
ENV GIT_SHA=$GIT_SHA
CMD ["node", "--enable-source-maps", "dist/index.js"]
