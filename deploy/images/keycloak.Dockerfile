FROM quay.io/keycloak/keycloak:26.8.4
COPY deploy/keycloak/realm.production.json /opt/keycloak/data/import/realm.json
COPY infra/keycloak/theme/openclm /opt/keycloak/themes/openclm
USER 1000
