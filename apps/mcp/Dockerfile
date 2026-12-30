# Build from the repository root: docker build -f apps/mcp/Dockerfile .
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY apps/mcp/package.json apps/mcp/package.json
RUN npm ci --workspace=@bytecrunch/contracts-mcp --include-workspace-root
COPY apps/mcp apps/mcp
RUN npm run build -w @bytecrunch/contracts-mcp

FROM node:22-alpine AS runtime-deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/mcp/package.json apps/mcp/package.json
RUN npm ci --omit=dev --workspace=@bytecrunch/contracts-mcp

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production MCP_HOST=0.0.0.0
RUN apk upgrade --no-cache && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx
COPY --chown=node:node --from=runtime-deps /app/node_modules ./node_modules
COPY --chown=node:node --from=build /app/apps/mcp/package.json ./apps/mcp/package.json
COPY --chown=node:node --from=build /app/apps/mcp/dist ./apps/mcp/dist
COPY --chown=node:node --from=build /app/apps/mcp/skills ./apps/mcp/skills
USER node
EXPOSE 3005
CMD ["node", "apps/mcp/dist/index.js"]
