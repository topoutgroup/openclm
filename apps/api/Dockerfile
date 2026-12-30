FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json* tsconfig.base.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/domain/package.json packages/domain/package.json
COPY packages/api-spec/package.json packages/api-spec/package.json
RUN npm ci
COPY apps/api apps/api
COPY packages/domain packages/domain
COPY packages/api-spec packages/api-spec
RUN npm run api:generate && npm run build -w @bytecrunch/contracts-domain && npm run build -w @bytecrunch/contracts-api

# Runtime dependencies only: compilers, test runners, and other dev tooling stay out of the image.
FROM node:22-alpine AS runtime-deps
WORKDIR /app
COPY package.json package-lock.json* ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/domain/package.json packages/domain/package.json
COPY packages/api-spec/package.json packages/api-spec/package.json
# The PDF fonts are used in one weight and format; the rest would add about 130 MB.
RUN npm ci --omit=dev --workspace=@bytecrunch/contracts-api \
  && find node_modules/@fontsource/noto-* -path '*/files/*' ! -name '*-400-normal.woff' -type f -delete

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
# Pick up Alpine security fixes newer than the base image, and drop npm, which the runtime never uses.
RUN apk upgrade --no-cache && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx
COPY --chown=node:node --from=runtime-deps /app/node_modules ./node_modules
COPY --chown=node:node --from=build /app/apps/api/dist ./apps/api/dist
COPY --chown=node:node --from=build /app/apps/api/package.json ./apps/api/package.json
COPY --chown=node:node --from=build /app/packages/domain/dist ./packages/domain/dist
COPY --chown=node:node --from=build /app/packages/domain/package.json ./packages/domain/package.json
COPY --chown=node:node --from=build /app/packages/api-spec/generated ./packages/api-spec/generated
RUN mkdir -p /var/lib/bytecrunch/artifacts && chown node:node /var/lib/bytecrunch/artifacts
USER node
CMD ["node", "apps/api/dist/index.js"]
