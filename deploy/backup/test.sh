#!/bin/sh
# Full drill against throwaway containers: back up, lose everything, restore, compare. Needs Docker.
# BACKUP_IMAGE skips the build and tests an image that already exists.
set -eu
cd "$(dirname "$0")/../.."
id=openclm-backup-test-$$
image=${BACKUP_IMAGE:-$id}
work=$(mktemp -d)
cleanup() {
  docker rm -fv "$id-db" "$id-new" "$id-s3" >/dev/null 2>&1 || true
  docker volume rm "$id-files" "$id-seal" "$id-files2" "$id-seal2" >/dev/null 2>&1 || true
  docker network rm "$id" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT
fail() { echo "FAILED: $1" >&2; exit 1; }

[ -n "${BACKUP_IMAGE:-}" ] || docker build -q -f deploy/images/backup.Dockerfile -t "$image" . >/dev/null
docker network create "$id" >/dev/null
start_db() {
  docker run -d --name "$1" --network "$id" -e POSTGRES_USER=contracts -e POSTGRES_PASSWORD=test -e POSTGRES_DB=contracts \
    -v "$PWD/infra/postgres/init.sql:/docker-entrypoint-initdb.d/01-init.sql:ro" postgres:17-alpine >/dev/null
  for _ in $(seq 60); do docker exec "$1" pg_isready -q -h 127.0.0.1 -U contracts -d keycloak && return; sleep 1; done
  fail "database did not start"
}
sql() { docker exec -i "$1" psql -U contracts -d "$2" -v ON_ERROR_STOP=1 -Atq; }

start_db "$id-db"
docker run -d --name "$id-s3" --network "$id" -e ROOT_ACCESS_KEY=test-key -e ROOT_SECRET_KEY=test-secret \
  versity/versitygw:v1.12.0 --port :9000 posix /tmp >/dev/null
docker exec "$id-s3" mkdir -p /tmp/backups

# A file the API would have stored, owned by its user and readable by nobody else.
printf 'signed contract' > "$work/contract"
sum=$(sha256sum "$work/contract" | cut -d' ' -f1)
key=tenant/agreement/executed_pdf/$sum-contract.pdf
docker run --rm -i -u 0 -v "$id-files:/data/artifacts" -v "$id-seal:/data/seal" "$image" sh -ec \
  "mkdir -p /data/artifacts/$(dirname "$key"); cat > /data/artifacts/$key; chmod 0440 /data/artifacts/$key; chown -R 1000:1000 /data/artifacts; echo seal > /data/seal/seal.p12; chmod 0444 /data/seal/seal.p12" < "$work/contract"
sql "$id-db" contracts <<SQL
CREATE TABLE agreements (id text PRIMARY KEY, payload jsonb); INSERT INTO agreements VALUES ('a1', '{"title":"Kept"}');
CREATE TABLE agreement_artifacts (id text PRIMARY KEY, payload jsonb); INSERT INTO agreement_artifacts VALUES ('f1', '{"storageKey":"$key"}');
CREATE TABLE external_contract_files (contract_id text PRIMARY KEY, payload jsonb);
SQL
echo "CREATE TABLE realm (id text); INSERT INTO realm VALUES ('bytecrunch');" | sql "$id-db" keycloak

docker run --rm "$image" age-keygen > "$work/key" 2>/dev/null
recipient=$(grep -oE 'age1[0-9a-z]+' "$work/key")
backup() {
  docker run --rm --network "$id" -v "$id-files:/data/artifacts:ro" -v "$id-seal:/data/seal:ro" \
    -e PGHOST="$id-db" -e PGUSER=contracts -e PGPASSWORD=test -e BACKUP_AGE_RECIPIENT="$recipient" \
    -e BACKUP_S3_ENDPOINT="http://$id-s3:9000" -e BACKUP_S3_REGION=us-east-1 -e BACKUP_S3_BUCKET=backups \
    -e BACKUP_S3_ACCESS_KEY_ID=test-key -e BACKUP_S3_SECRET_ACCESS_KEY="${1:-test-secret}" \
    -e PDF_SEAL_PASSWORD='s$al "pw"' -e PLUGIN_ENCRYPTION_KEY=p -e OIDC_CLIENT_SECRET=o -e WEBHOOK_SIGNING_SECRET=w -e KEYCLOAK_ADMIN_PASSWORD=k \
    "$image" openclm-backup
}
backup
refuses() { # MESSAGE COMMAND...: the command must fail, and for the expected reason
  message=$1; shift
  if "$@" > "$work/output" 2>&1; then fail "expected a failure: $message"; fi
  grep -q "$message" "$work/output" || { cat "$work/output" >&2; fail "failed for another reason than: $message"; }
}
refuses 'error: 403' backup wrong-secret
[ "$(docker exec "$id-s3" ls /tmp/backups | wc -l)" = 1 ] || fail "expected one stored backup"
docker cp -q "$id-s3:/tmp/backups/." "$work/stored"
cat "$work"/stored/*.age > "$work/backup.age"
! grep -aq 'Kept' "$work/backup.age" || fail "the backup is readable without the key"

start_db "$id-new"
restore() {
  user=$1; shift
  docker run --rm -u "$user" --network "$id" -v "$id-files2:/data/artifacts" -v "$id-seal2:/data/seal" -v "$work:/restore:ro" \
    -e PGHOST="$id-new" -e PGUSER=contracts -e PGPASSWORD=test "$image" openclm-restore "$@"
}
chmod 0755 "$work"; chmod 0644 "$work/key" "$work/backup.age"
restore 1000 check /restore/backup.age /restore/key
restore 1000 secrets /restore/backup.age /restore/key | grep -qF 's$al "pw"' || fail "secrets were not restored"
restore 0 apply /restore/backup.age /restore/key
[ "$(echo "SELECT payload->>'title' FROM agreements" | sql "$id-new" contracts)" = Kept ] || fail "agreement was not restored"
[ "$(echo 'SELECT id FROM realm' | sql "$id-new" keycloak)" = bytecrunch ] || fail "sign-in data was not restored"
# Read as the API's user, which must own the files again.
docker run --rm -i -v "$id-files2:/data/artifacts" -v "$id-seal2:/data/seal" "$image" sh -ec "cat /data/artifacts/$key; cat /data/seal/seal.p12 >/dev/null" | cmp - "$work/contract" || fail "contract file was not restored"
refuses 'database is not empty' restore 0 apply /restore/backup.age /restore/key

docker run --rm -u 0 -v "$id-files:/data/artifacts" "$image" sh -c "chmod u+w /data/artifacts/$key; echo damage >> /data/artifacts/$key"
refuses 'Stored file is damaged' backup
docker run --rm -u 0 -v "$id-files:/data/artifacts" "$image" rm "/data/artifacts/$key"
refuses 'file is missing from the backup' backup
echo "Backup and restore drill passed."
