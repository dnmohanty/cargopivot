FROM node:22-alpine AS builder
WORKDIR /repo
RUN corepack enable && corepack prepare pnpm@latest --activate
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY packages/solver ./packages/solver
COPY apps/a2a-server ./apps/a2a-server
RUN pnpm install --no-frozen-lockfile --ignore-scripts --filter @cargopivot/solver --filter @cargopivot/a2a-server
RUN pnpm --filter @cargopivot/solver build && pnpm --filter @cargopivot/a2a-server build

FROM node:22-alpine AS runner
WORKDIR /repo
ENV NODE_ENV=production
ENV PORT=8080
COPY --from=builder /repo/node_modules ./node_modules
COPY --from=builder /repo/packages/solver/package.json ./packages/solver/package.json
COPY --from=builder /repo/packages/solver/dist ./packages/solver/dist
COPY --from=builder /repo/apps/a2a-server/package.json ./apps/a2a-server/package.json
COPY --from=builder /repo/apps/a2a-server/node_modules ./apps/a2a-server/node_modules
COPY --from=builder /repo/apps/a2a-server/dist ./apps/a2a-server/dist
EXPOSE 8080
CMD ["node", "apps/a2a-server/dist/server.js"]
