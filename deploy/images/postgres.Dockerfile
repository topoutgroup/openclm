FROM postgres:17-alpine
COPY infra/postgres/init.sql /docker-entrypoint-initdb.d/01-init.sql
USER postgres
