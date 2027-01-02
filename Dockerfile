# Production image for the IMSDA Events Next.js application.
#
# build stage : install all dependencies, generate the Prisma client, build Next.
# runner stage: apply migrations (and optional seed) on start, then serve the app.
#
# Debian slim is used (rather than Alpine) for reliable Prisma engine/OpenSSL support.

FROM node:22-bookworm-slim AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
ENV NEXT_BUILD_TSCONFIG=tsconfig.build.json
# Skip Next's build-time type check in the image: it needs more memory than the
# 4 GB production server has. CI type-checks the whole project, so deploy only
# commits whose CI is green. A bigger host can restore the check with
# `--build-arg NEXT_SKIP_BUILD_TYPECHECK=0`. Local builds still type-check; CI does it in its own job.
ARG NEXT_SKIP_BUILD_TYPECHECK=1
ENV NEXT_SKIP_BUILD_TYPECHECK=${NEXT_SKIP_BUILD_TYPECHECK}

# These values affect build-time metadata (EMBED_ALLOWED_ORIGINS is read at
# request time by proxy.ts, so the runtime value is the one that counts). They contain no
# credentials, and Compose supplies the same values again when the app runs.
# Passing them into the image keeps canonical URLs, iframe policy, and Square's
# CSP hosts aligned when a deployment moves to a different public origin.
ARG APP_BASE_URL=http://localhost:3000
ARG EMBED_ALLOWED_ORIGINS="'self' https://imsda.org https://*.imsda.org"
ARG SQUARE_ENVIRONMENT=sandbox
ARG SQUARE_ENABLE_PRODUCTION=false
ARG APP_RELEASE_SHA=
ENV APP_BASE_URL=${APP_BASE_URL}
ENV EMBED_ALLOWED_ORIGINS=${EMBED_ALLOWED_ORIGINS}
ENV SQUARE_ENVIRONMENT=${SQUARE_ENVIRONMENT}
ENV SQUARE_ENABLE_PRODUCTION=${SQUARE_ENABLE_PRODUCTION}
ENV APP_RELEASE_SHA=${APP_RELEASE_SHA}
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*

# Install dependencies first. `postinstall` runs `prisma generate` and a small patch to
# Prisma's client, so the schema and that script must be present before `npm ci`.
COPY package.json package-lock.json ./
COPY prisma ./prisma
COPY scripts/postinstall ./scripts/postinstall
RUN npm ci

# Build the app. The placeholder DATABASE_URL only satisfies env-shape validation
# at build time; `next build` does not contact a database. The production-only
# tsconfig keeps tests and operator scripts out of Next's build-time typecheck;
# CI still runs the full-project typecheck before building the image.
COPY . .
ENV DATABASE_URL="postgresql://build:build@localhost:5432/build?schema=public"
RUN npx prisma generate && npm run build

FROM node:22-bookworm-slim AS runner
WORKDIR /app
ARG APP_RELEASE_SHA=
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
ENV APP_RELEASE_SHA=${APP_RELEASE_SHA}
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*

# Bring over the fully built app. Dependencies include the Prisma CLI and tsx,
# which the entrypoint needs at runtime for `migrate deploy` and `db seed`
# (the seed imports application modules, so the source tree is retained too).
COPY --from=build /app ./
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh

# Run as the image's unprivileged `node` user (uid 1000), not root (#1798). The
# app's code stays owned by root, so the running app cannot change it. Only two
# folders are writable: uploaded event files (a volume in every deployment; a
# new, empty named volume takes this folder's owner) and Next's own cache.
# A volume or key file that an earlier root container owns must be handed to
# uid 1000 once on the server: see docs/DEPLOY-DOCKER.md, "Running as the node
# user". The entrypoint refuses to start, before any migration, when it is not.
# The build's own cache is not needed to serve; starting the folder empty also
# keeps the ownership change from copying it into another layer.
RUN rm -rf /app/.next/cache \
  && mkdir -p /app/storage/event-assets /app/.next/cache \
  && chown -R node:node /app/storage /app/.next/cache
USER node

EXPOSE 3000
ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["npm", "run", "start"]
