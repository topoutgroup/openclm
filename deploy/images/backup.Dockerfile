# Nightly encrypted backups. Based on the database image so pg_dump always matches the server version.
# age is built here because the packaged one lags behind Go's security fixes.
FROM golang:1-alpine AS age
RUN CGO_ENABLED=0 go install -trimpath filippo.io/age/cmd/age@v1.3.2 filippo.io/age/cmd/age-keygen@v1.3.2

FROM postgres:17-alpine
# gosu belongs to the database image's own start script, which this image never runs.
RUN apk upgrade --no-cache && apk add --no-cache curl && rm -f /usr/local/bin/gosu
COPY --from=age /go/bin/age /go/bin/age-keygen /usr/local/bin/
COPY --chmod=0755 deploy/backup/openclm-backup deploy/backup/openclm-backup-loop deploy/backup/openclm-restore /usr/local/bin/
# User 1000 is the API's user, which owns the stored contracts.
RUN adduser -D -u 1000 backup && mkdir -p /data/artifacts /data/seal && chown backup:backup /data/artifacts
USER backup
HEALTHCHECK --interval=5m --start-period=15m CMD find /tmp/last-success -mmin -1560 | grep -q .
ENTRYPOINT []
CMD ["openclm-backup-loop"]
