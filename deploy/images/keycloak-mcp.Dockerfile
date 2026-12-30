FROM node:22-alpine
COPY infra/keycloak/enable-mcp.mjs /setup/enable-mcp.mjs
ENV OPENCLM_API_URL=http://api:3001
USER node
