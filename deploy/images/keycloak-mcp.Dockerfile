FROM node:22-alpine
COPY infra/keycloak/enable-mcp.mjs /setup/enable-mcp.mjs
USER node
