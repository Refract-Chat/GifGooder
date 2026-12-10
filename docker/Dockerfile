# Build context is the repo root:  docker build -f docker/Dockerfile .
# backend/ and frontend/ are independent projects, each with its own package.json and yarn.lock.

FROM node:22-bookworm-slim AS base
WORKDIR /app

# ---- backend production dependencies only ----
FROM base AS deps
COPY backend/package.json backend/yarn.lock backend/
RUN cd backend && yarn install --frozen-lockfile --production && yarn cache clean

# ---- compile the backend ----
FROM base AS build-backend
COPY backend/package.json backend/yarn.lock backend/
RUN cd backend && yarn install --frozen-lockfile
COPY backend backend
RUN cd backend && yarn build

# ---- build the public page and admin UI ----
FROM base AS build-frontend
COPY frontend/package.json frontend/yarn.lock frontend/
RUN cd frontend && yarn install --frozen-lockfile
COPY frontend frontend
RUN cd frontend && yarn build

# ---- runtime ----
# The backend serves the built frontend from ../frontend/dist, so the two keep their repo layout.
FROM deps AS runtime
ENV NODE_ENV=production \
    PORT=3000 \
    DATA_DIR=/data
WORKDIR /app/backend
COPY backend/bin bin
COPY --from=build-backend /app/backend/dist dist
COPY --from=build-frontend /app/frontend/dist /app/frontend/dist
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/api/v1/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "dist/index.js"]
