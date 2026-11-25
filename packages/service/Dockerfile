# The Embed service image. Build from the repository root:
#   docker build -f packages/service/Dockerfile --secret id=node_auth_token,env=NODE_AUTH_TOKEN .
# The secret is a GitHub token that reads @confidentialcrabcomputing packages.
FROM node:22-slim AS builder
RUN corepack enable
WORKDIR /app
COPY . .
# The token lives in a user-level .npmrc for this layer only, as in wisp-proxy.
# /out is the service with its production dependencies and nothing else.
RUN --mount=type=secret,id=node_auth_token \
    echo "//npm.pkg.github.com/:_authToken=$(cat /run/secrets/node_auth_token)" > ~/.npmrc && \
    pnpm install --frozen-lockfile --filter @wisp-embed/service... && \
    pnpm --filter @wisp-embed/service deploy --legacy --prod /out && \
    rm ~/.npmrc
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
EXPOSE 8787
CMD ["node", "dist/main.js"]
