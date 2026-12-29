FROM node:22-alpine AS build
WORKDIR /app
ARG VITE_API_URL=http://localhost:3001
ENV VITE_API_URL=$VITE_API_URL
COPY package.json package-lock.json* tsconfig.base.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/domain/package.json packages/domain/package.json
COPY packages/api-spec/package.json packages/api-spec/package.json
RUN npm ci
COPY apps/web apps/web
COPY packages/domain packages/domain
RUN npm run build -w @bytecrunch/contracts-domain && npm run build -w @bytecrunch/contracts-web

FROM nginx:1.30-alpine
# Pick up Alpine security fixes newer than the base image, and let nginx run without root.
RUN apk upgrade --no-cache \
  && sed -i 's,^pid .*,pid /tmp/nginx.pid;,' /etc/nginx/nginx.conf \
  && chown -R nginx:nginx /var/cache/nginx
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf
USER nginx
EXPOSE 3000
