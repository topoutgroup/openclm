# Backups and alerts

The `backup` service in the live Compose files makes one encrypted backup when it starts and one every day at `BACKUP_TIME` (UTC). It sends them to any S3-compatible storage.

Each backup holds everything needed to rebuild the installation on a new server: both databases (contracts and sign-in accounts), the stored contract files, the PDF seal, and the secrets that unlock them. Before it is uploaded, the copy is restored into a throwaway database, and every contract file the database names must be present and undamaged. After the upload, it is downloaded again and compared.

## The key

Backups are encrypted with a public key. Only the matching private key opens them, so neither the server nor the storage provider can read a stored backup.

**If the private key is lost, no backup can be opened.** Keep it in a password manager, in at least two people's reach, and never on the server.

Make a key pair on your own computer with [age](https://github.com/FiloSottile/age) (`brew install age` on a Mac):

```bash
age-keygen -o openclm-backup-key.txt
```

The line starting `age1` is the public key, for `BACKUP_AGE_RECIPIENT`. The file is the private key.

To change keys, set the new public key and redeploy. Keep the old private key until the last backup made with it has expired.

## Storage

Use a private bucket only for these backups. The service never deletes anything, so the bucket decides how long backups last:

- a lifecycle rule that deletes objects starting `openclm-` after 35 days;
- a lock (object retention) of 30 days on the same prefix, so that someone who breaks into the server cannot destroy the backups with its storage key.

Give the service a key that can read and write objects in that one bucket. On Cloudflare R2 the endpoint is `https://<account id>.r2.cloudflarestorage.com` and the region is `auto`. A single backup can be up to 5 GB.

A contract deleted from the app stays in the backups until they expire.

## Settings

| Variable | Value |
| --- | --- |
| `BACKUP_S3_ENDPOINT`, `BACKUP_S3_BUCKET` | Where to store backups |
| `BACKUP_S3_ACCESS_KEY_ID`, `BACKUP_S3_SECRET_ACCESS_KEY` | The bucket's key |
| `BACKUP_S3_REGION` | `auto` unless your provider needs one |
| `BACKUP_AGE_RECIPIENT` | The public key |
| `BACKUP_TIME` | UTC, `07:30` by default |
| `BACKUP_SUCCESS_URL`, `BACKUP_FAILURE_URL` | Called after a good or a failed backup |

Until the endpoint, bucket, bucket key and public key are all set, the service logs `BACKUPS ARE OFF` and does nothing. The container reports unhealthy when there has been no good backup for 26 hours.

## Alerts

Alerts have to come from outside the server, or they go down with it.

- **Outage:** point an uptime monitor at `https://<api address>/health/ready`. It answers 200 only when the API, its database and its file storage work. It does not cover the web pages or the sign-in service.
- **Backups:** use a monitor that expects a daily call, so it also notices when the server is gone. For Sentry, create a cron monitor and set the two URLs to `https://<ingest host>/api/<project id>/cron/<monitor slug>/<public key>/?status=ok` and the same with `?status=error`.

## Checking a backup

Do this once after setup and then every three months. Download a backup from the bucket to a computer with Docker, next to the private key file, and run:

```bash
docker run --rm -v "$PWD:/restore:ro" ghcr.io/topoutgroup/openclm-backup:latest \
  openclm-restore check /restore/<backup file> /restore/openclm-backup-key.txt
```

It opens the backup, restores it into a throwaway database inside that container and checks every file. It changes nothing. Record the date and result.

## Restoring onto a new server

1. Set up the Compose file with the same variables. `openclm-restore secrets <backup file> <key file>` prints the secrets that must be the same as before: the PDF seal password, plugin encryption key, sign-in client secret, webhook secret and Keycloak admin password. On Coolify these are `SERVICE_PASSWORD_64_SEAL`, `_PLUGIN`, `_OIDC`, `_WEBHOOK` and `_KCADMIN`. The other secrets can be new.
2. Start **only** `postgres`. If the other services have already run, stop them and empty the volumes first: the restore refuses to write over existing data.
3. Put the backup and the private key in a folder on the server and restore, using the network and volume names that `docker network ls` and `docker volume ls` show:

   ```bash
   docker run --rm -u 0 --network <network> -v "$PWD:/restore:ro" \
     -v <artifact-data volume>:/data/artifacts -v <seal volume>:/data/seal \
     -e PGHOST=postgres -e PGUSER=contracts -e PGPASSWORD=<postgres password> \
     ghcr.io/topoutgroup/openclm-backup:<version> openclm-restore apply /restore/<backup file> /restore/<key file>
   ```

4. Delete the private key from the server, then start everything with the app version that made the backup. Sign in, open a signed contract and download its PDF.

Emails and webhooks that were waiting when the backup was made are sent again after a restore.

`deploy/backup/test.sh` runs this whole drill against throwaway containers. CI runs it on every pull request.
