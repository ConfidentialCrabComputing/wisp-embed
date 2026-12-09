# The Embed service image. Build from the repository root:
#   docker build -f packages/service/Dockerfile .
FROM node:22-slim AS builder
RUN corepack enable
WORKDIR /app
COPY . .
# /out is the service with its production dependencies and nothing else.
RUN pnpm install --frozen-lockfile --filter @wisp-embed/service... && \
    pnpm --filter @wisp-embed/service deploy --legacy --prod /out
# fetch-model checks every file of the embedding model against its pinned hash.
RUN pnpm --filter @wisp-embed/service build && pnpm --filter @wisp-embed/service fetch-model

# dist/main.js finds migrations/, catalogue.json and models/ one directory up.
FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0
COPY --from=builder /out/node_modules ./node_modules
COPY --from=builder /out/package.json ./
COPY --from=builder /app/packages/service/dist ./dist
COPY --from=builder /app/packages/service/migrations ./migrations
COPY --from=builder /app/packages/service/catalogue.json ./
COPY --from=builder /app/packages/service/models ./models
RUN apt-get update && apt-get install -y --no-install-recommends tini && \
    rm -rf /var/lib/apt/lists/* && chmod 0700 /run
EXPOSE 8787
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "dist/main.js"]
