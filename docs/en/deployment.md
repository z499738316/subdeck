---
status: current
owner: dev
updated: 2027-01-02
canonical_for: ["en-deployment"]
supersedes: []
---

# Deployment

This document covers Docker, Compose, reverse proxying, backup, rollback, multi-architecture builds, collector signing and image metadata. The Chinese document [`docs/usage.md`](../usage.md) remains the source of truth; this page mirrors its deployment-related facts in English.

## 1. Runtime shape

- One Node.js 26.13+ container serves the admin UI, the `/api/v1` API, public aggregates, the AI gateway, MCP endpoints and monitoring endpoints.
- The default entry point is Fastify (`server.ts` to `src/entry/fastify-entry.ts`); there is no legacy HTTP fallback. Admin APIs are available under `/api/v1`; the 4.0 `/deck/api/v1` prefix was removed in 4.1.
- Data is SQLite plus an optional `secret.key` under `DATA_DIR`; the container uses `/data`. An empty database does not generate `secret.key` automatically.
- The image embeds the Sub-Store conversion core and VictoriaMetrics. Both run on loopback only; the only exposed port is `8787`.
- `GET /health` returns `{"status":"ok","version":"<version>"}` and is used by the container health check.

## 2. Docker run

```bash
docker run -d --name subdeck \
  -p 8787:8787 \
  -v "$PWD/data:/data" \
  -v "$PWD/substore-data:/data/substore" \
  z499738316/subdeck:latest
```

- Published image: Docker Hub `z499738316/subdeck` (`4.42.0` / `latest`).
- The admin UI is served from the site root; open `http://<server>:8787/`.
- There is no default password. On first start the database is initialized and a setup page asks you to create the administrator account and password.
- `data/secret.key` is not created automatically on first initialization: an empty database without ciphertext runs without it. When the administrator first saves data that needs encryption (AI Workbench key, AI model upstream keys, notification channels, aggregate access keys, subscription access tokens, MCP server/aggregation configuration, host tokens, service-monitor targets/summaries, status-page token, TOTP secrets, or off-site backup WebDAV credentials), a missing key fails closed and no new key is generated. A database that already contains ciphertext must be started with the paired `secret.key` restored from backup; a new instance may provision a 32-byte `0600` `secret.key` in `DATA_DIR` before the first encrypted save. `secret.key` encrypts those secrets and resource version payloads, and is also the HMAC key for 2FA recovery-code hashes and login challenges, aggregate access-key digests and deriving the video task signing key. Aggregate and MCP aggregate version snapshots (`aggregate_versions.config_json` / `mcp_aggregation_versions.config_json`) are redacted plaintext (shared structured redaction with fail-closed handling for detected residual sensitive forms, covering known structured forms only; the database stores the internal placeholder `⟦••••⟧`), contain no access keys, tokens, budget or member credentials, and do not depend on `secret.key`. `data/` and `substore-data/` must be backed up together; losing `secret.key` makes existing ciphertext unrecoverable.
- Optional environment variables:

```bash
docker run -d --name subdeck \
  -p 8787:8787 \
  -e ADMIN_PASSWORD='<strong-password>' \
  -e VM_ENABLED=0 \
  -v "$PWD/data:/data" \
  -v "$PWD/substore-data:/data/substore" \
  z499738316/subdeck:latest
```

`ADMIN_PASSWORD` synchronizes the administrator password on every start and is visible through `docker inspect`; when it differs from the stored hash, all existing login sessions are invalidated; remove it after setup or password recovery. `VM_ENABLED=0` disables the embedded VictoriaMetrics integration and returns to single-process behavior.

- The image is built for the Node.js runtime only; it does not need npm dependencies installed on the host.
- Files under `/data` include `subdeck.db`, `substore/`, `victoriametrics/`, `mcp-work/` and `mcp-home/`, plus `secret.key` when it has been provisioned or restored.

## 3. Docker Compose

The repository Compose file does not build images. Build the local image first, then start the stack:

```bash
KEY_DIR=$(mktemp -d)
openssl genpkey -algorithm ed25519 -out "$KEY_DIR/agent.key"
chmod 600 "$KEY_DIR/agent.key"
PUB=$(openssl pkey -in "$KEY_DIR/agent.key" -pubout -outform DER | tail -c 32 | base64 -w0)
docker build \
  --build-arg AGENT_TEST_BUILD=1 \
  --build-arg AGENT_TEST_PUBLIC_KEY_B64="$PUB" \
  --build-arg VERSION="$(node -p "require('./package.json').version")" \
  --build-arg REVISION="$(git rev-parse --short HEAD)" \
  --secret id=agent_signing_key,src="$KEY_DIR/agent.key" \
  -t sub-deck:latest .
rm -rf "$KEY_DIR"
docker compose up -d
```

- The temporary Ed25519 key is a development/test key. Collectors built with it cannot auto-upgrade; this build path must not be used for a production release. See section 9.
- To use an already published image instead, set `SUB_DECK_IMAGE`:

```bash
SUB_DECK_IMAGE=z499738316/subdeck:latest docker compose up -d
```

- Compose maps `./data` to `/data` and `./substore-data` to `/data/substore`, and mounts `./proxy` for the optional Unix socket. `docker compose down` keeps the host data directories.
- Stop and start:

```bash
docker compose down
docker compose up -d
```

- Logs: `docker compose logs -f sub-deck`.

## 4. Reverse proxy and HTTPS

Run Subdeck behind a TLS-terminating reverse proxy. The application itself listens on plain HTTP and is served from the site root by default. Sub-path reverse proxying is supported when the frontend is built with `VITE_BASE_PATH` (for example `/subdeck/`) and the reverse proxy strips the prefix and forwards `X-Forwarded-Prefix`; health checks and public links then use `/subdeck/...`. The login Cookie `Path` remains `/`, so use a dedicated subdomain if another app on the same domain uses the same cookie name.

Nginx example:

```nginx
server {
    listen 443 ssl;
    http2 on;
    server_name router.example.com;

    ssl_certificate     /etc/letsencrypt/live/router.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/router.example.com/privkey.pem;

    # Normal imports are limited to 8 MiB; AI gateway requests to 32 MiB.
    # Keep the proxy limit slightly higher so the application can return its JSON error.
    client_max_body_size 34m;

    location / {
        proxy_pass http://127.0.0.1:8787;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Connection "";

        # AI gateway SSE: disable buffering and allow long reads.
        proxy_buffering off;
        proxy_read_timeout 300s;
    }
}
```

- Set `TRUST_PROXY=127.0.0.1,::1` when nginx runs on the same host, or the actual proxy IP/CIDR/hostname. Without it, `X-Forwarded-For` is ignored and login/audit/access logs record the proxy address for every client.
- `TRUST_PROXY` supports IPs, CIDRs and hostnames. Hostnames are resolved at startup and refreshed about every 30 seconds; a failed resolution means the hostname is not trusted.
- For a multi-level proxy chain, list every proxy hop that should be skipped when resolving the client IP. Prefer resolvable hostnames over fixed addresses.
- Docker on a host with nginx usually sees the Docker bridge gateway rather than `127.0.0.1`; set `TRUST_PROXY` to the actual proxy address or let nginx and the container share the host network.
- Do not expose port `8787` directly to the public internet. Only the reverse proxy should reach it.
- Set `X-Forwarded-Proto: https` in the proxy; the session cookie then receives the `Secure` attribute and HSTS is emitted for trusted HTTPS requests.
- `COOKIE_DOMAIN=.example.com` can share the login cookie between subdomains; both sites must use the same protocol.

### Unix socket for the proxy

When nginx and Subdeck share a directory, use a Unix socket instead of a trusted IP:

```yaml
services:
  sub-deck:
    environment:
      PROXY_SOCKET: /run/subdeck-proxy/subdeck.sock
    volumes:
      - ./proxy:/run/subdeck-proxy
```

```nginx
location / {
    proxy_pass http://unix:/run/subdeck-proxy/subdeck.sock:;
}
```

Only connections on this socket trust `X-Forwarded-For`. The entrypoint prepares the socket directory for the `node` user and the application creates the socket with mode `0666`. Do not mount the shared directory as `0700`.

### Shared proxy secret

If nginx and Subdeck cannot share a directory, set `PROXY_SECRET` on both sides and have nginx send the same value in `X-Subdeck-Proxy-Token`:

```nginx
proxy_set_header X-Subdeck-Proxy-Token "<shared-secret>";
```

The secret is never written to logs or forwarded to AI upstreams. Rotate it on both sides together.

## 5. Backup and restore

All persistent state is under `DATA_DIR`:

| Path | Content |
| --- | --- |
| `subdeck.db` | Resources, aggregates, versions, settings, password hash, encrypted keys/configuration, checks, monitoring, MCP, AI usage and notification records. |
| `secret.key` | 32-byte AES-256-GCM key for saved ciphertext: AI Workbench key, AI model upstream keys, notification channel configuration, resource version payloads, aggregate access keys, subscription access tokens, MCP server/aggregation configuration, host tokens, service-monitor targets/summaries, status-page token, TOTP secrets and off-site backup WebDAV credentials; also the HMAC key for recovery codes, 2FA challenges, access-key digests and video signing-key derivation. Not generated automatically for an empty database; must be backed up with the database and must match existing ciphertext. |
| `admin-password.txt` | Legacy first-run password file; new versions never create it and remove it after a password change. |
| `.subdeck.lock` | Runtime data-directory lifecycle lock (JSON, 0600, with pid/hostname/role), created at service start and removed on clean shutdown. A stale lock from a dead process on the same host (including a previous run whose PID has been reused by the current process) is cleaned automatically; a cross-host/container lock is never taken over automatically and fails closed for service, restore and migration operations until it is removed manually after confirming no service is running. |
| `substore/` | Embedded subscription engine data (mapped to `substore-data/` on the host in the Compose example). |
| `victoriametrics/` | Embedded VictoriaMetrics data. Ignored by older images but must be included in a full backup. |

Cold backup is the safest option because VictoriaMetrics files copied from a running container may be inconsistent:

```bash
docker compose stop
STAMP=$(date +%F-%H%M%S)
mkdir -p backups
cp -a data "backups/subdeck-$STAMP"
cp -a substore-data "backups/substore-$STAMP"
docker compose start
```

- The backup list must include `subdeck.db`, `secret.key` and `victoriametrics/`, plus `substore/` (inside `substore-data`).
- Restore by putting the backed-up `data` contents back into `./data` and `substore-data` contents back into `./substore-data`, then start the container and check public links, keys, monitoring and VM history. The online/automated package contains `subdeck.db`, `secret.key`, `manifest.json` and `SHA256SUMS` only; `substore/` and `victoriametrics/` are not included, so a full restore requires the cold backup steps above (stop the service; keep `DATA_DIR` 0700 and `subdeck.db`/`secret.key` 0600; keep the database and `secret.key` paired).

```bash
docker compose stop
# Verify the backup before restoring: required files exist; verify hashes when manifest/SHA256SUMS are present
test -f "backups/subdeck-$STAMP/subdeck.db" && test -f "backups/subdeck-$STAMP/secret.key"
if [ -f "backups/subdeck-$STAMP/SHA256SUMS" ]; then
  (cd "backups/subdeck-$STAMP" && sha256sum -c SHA256SUMS)
fi
# Rename the old directories instead of deleting them; remove them only after a successful restore
mv data "data.bak-$STAMP"
mv substore-data "substore-data.bak-$STAMP"
cp -a "backups/subdeck-$STAMP" data
cp -a "backups/substore-$STAMP" substore-data
docker compose start
# Check the service, public links, keys and VM history, then remove data.bak-$STAMP and substore-data.bak-$STAMP
```

- Keep `SUB_DECK_SQLITE_JOURNAL_MODE` consistent between the service and the backup/restore/migrate CLIs (default `wal`; set `delete` on both when rolling back to DELETE). In default `wal` mode, running `db-backup` against a database still in DELETE mode switches the source connection to WAL; set `SUB_DECK_SQLITE_JOURNAL_MODE=delete` on both the service and the CLI if it must stay DELETE.
- Backups contain the password hash and the encryption key. Store them with restrictive permissions (0600 files, 0700 directory).
- `npm run db:backup -- --data-dir <DATA_DIR> --out <BACKUP_DIR>` creates a `VACUUM INTO` snapshot with `manifest.json` and `SHA256SUMS`; `npm run db:restore -- --backup <BACKUP_DIR> --data-dir <DATA_DIR> --force` restores it and keeps a pre-restore backup. Both refuse a database with foreign-key conflicts; restore also rejects historical packages carrying a conflict marker.
- Verify a backup bundle read-only with `npm run db:verify -- --bundle <BACKUP_DIR>` (`db-backup-verify`): required files, `SHA256SUMS` hashes, database `integrity_check` and DB/key pairing; supports `--expect-table`/`--min-rows` assertions and `--write-summary`. Exit code 0 = pass, 1 = verification failed, 2 = usage error. Verify every backup used as a release rollback point before switching or restoring.
- Settings → Service and integrations → Data backup offers a one-time manual online snapshot download: it generates a `tar.gz` containing `subdeck.db`, `secret.key`, `manifest.json` and `SHA256SUMS` (never `substore/` or `victoriametrics/`). The download requires an explicit confirmation checkbox, is limited to 2 requests per 5 minutes per IP, returns `Cache-Control: no-store`, and writes a backup download audit entry containing only table count and archive size. The admin UI does not offer browsing, downloading, deleting, renaming, restoring or decrypting automated backup packages; those packages must be retrieved from local or remote storage and restored offline.

### Automated local backups and WebDAV replicas (4.8.0)

Settings → Service and integrations → Automated backup and off-site replica can create a single-file snapshot every day (off by default, default 03:00 server local time; set `TZ` on the container). Each run writes `subdeck-backup-<UTC timestamp>-<random>.tar.gz` into `DATA_DIR/backups` (or a configured absolute directory; directory 0700, package 0600). The package contains only `subdeck.db` (consistent `VACUUM INTO` snapshot), `secret.key`, `manifest.json` and `SHA256SUMS`; `substore/`, `victoriametrics/`, `mcp-work/`, `mcp-home/` and collector assets are **not** included, so the cold backup above is still required for a full restore. Local retention is 1–30 (default 7): the new package is published before the oldest matching files are removed, and only regular files matching the feature prefix/extension are ever deleted. Manual "Back up now" shares the same retention set, is limited to 3 runs per 10 minutes, and returns 409 while another run is in progress.

Encryption is off by default. When enabled, the passphrase is read only from the `BACKUP_PASSPHRASE` environment variable (12–128 characters): it is never stored in the database, settings, package, logs, audit, notifications or the UI. Packages are a single `.tar.gz.enc` (AES-256-GCM with scrypt, fresh salt and nonce per package). A missing or weak passphrase fails the run closed; it never falls back to an unencrypted package. Losing the passphrase means the encrypted packages cannot be recovered. Unencrypted packages contain `secret.key` and the admin password hash — treat them as credentials.

The optional off-site replica supports WebDAV over HTTPS with Basic Auth only (no S3 in this release). The URL must point to an existing directory; loopback, private, link-local, CGNAT and cloud metadata addresses and `.local/.internal/.lan` hostnames are rejected, DNS is re-resolved and pinned for every request, and redirects are revalidated per hop without cross-origin following. Credentials are encrypted with `secret.key` and the API only reports whether they are configured. There is no connectivity test button: save the configuration and use "Back up now" to verify. Disabling the replica or changing the URL does not migrate or delete files in the old directory. `backup_succeeded` / `backup_failed` notification events are available but not subscribed by default.

The admin UI does not offer browsing, downloading, deleting, renaming, restoring or decrypting automated backup packages (the manual online snapshot under Settings → Service and integrations → Data backup above is a one-time export). Restore path: stop the service, retrieve the package from local or remote storage, decrypt and verify it offline, then run `db-restore.js`:

```bash
# Read the passphrase from the environment or a hidden terminal prompt; do not pass it as an argument
read -r -s BACKUP_PASSPHRASE; export BACKUP_PASSPHRASE
node dist/scripts/backup-decrypt.js <package.tar.gz.enc> <new-empty-directory>
node dist/scripts/db-restore.js --backup <new-empty-directory> --data-dir <DATA_DIR>
```

The CLI writes the decrypted stream to a `0600` temporary file with a `.partial` suffix inside the new `0700` output directory, and publishes the four final files only after GCM authentication, package structure, `SHA256SUMS`, database integrity and DB/key pairing have all passed. Wrong passphrase, tampering, missing entries or a non-empty output directory fails and removes the temporary plaintext together with the directory created for this run. It never accepts a command-line passphrase. `SIGINT`, `SIGTERM` and `SIGHUP` also remove the temporary file before exiting. If the process is killed with `SIGKILL` or the host loses power after decryption has started, a `.partial` plaintext archive can remain in the output directory (file `0600`, directory `0700`); delete that directory or any `.subdeck-restore-*` entry before retrying. The next run cleans a directory that contains only such temporary entries and reuses it. Unencrypted packages can be verified with `SHA256SUMS` and restored directly. Packages encrypted with an older passphrase still need that old passphrase. Rolling back to an older image cannot be done by swapping the image alone when the rollback crosses a version that added migrations: starting from 3.0, every database migration is recorded in `schema_migrations`, and an older image refuses to start when it meets a newer unknown migration. In that case stop the service and restore the matching `subdeck.db` and `secret.key` as a pair from the same backup point (`db-restore.js --force`); automated backup settings and recent runs travel with the database. For upgrades that added no migration (e.g. 4.42.0 → 4.41.0), stopping the service and starting the previous image is enough. Keep `substore/` and `victoriametrics/` in a full cold backup: the online/automated package contains only `subdeck.db`, `secret.key`, `manifest.json` and `SHA256SUMS`, never `substore/` or `victoriametrics/`.

### SQLite storage mode (WAL + FULL)

- `subdeck.db` runs with `journal_mode=WAL` and `synchronous=FULL` (never `NORMAL`, which can lose the last committed transaction). During runtime the data directory contains `subdeck.db-wal` and `subdeck.db-shm` with mode 0600; stopping the service checkpoints and removes them.
- Keep `DATA_DIR` (0700) on a local filesystem or local Docker volume. **WAL does not support NFS, SMB/CIFS or other shared/network filesystems.**
- Use `db-backup` (`VACUUM INTO`) or automated backups for online snapshots; the package contains only `subdeck.db` without `-wal`/`-shm`. Do not copy a live `subdeck.db` as a backup. Stop the service before cold backup or restore, and never keep stale `-wal`/`-shm`/`-journal` files next to a restored database (`db-restore.js --force` clears them and rolls back on normal failure; if the rollback itself fails, kept `.rollback-*`/pre-restore copies require the manual recovery steps above, where `--recover-rollback` restores the matching sidecars together with the database after validating WAL-inclusive row counts).
- Rollback to `DELETE`: stop the service, run `PRAGMA wal_checkpoint(TRUNCATE)` then `PRAGMA journal_mode=DELETE` on `DATA_DIR/subdeck.db` via `node:sqlite`, and confirm no `-wal`/`-shm` sidecar remains. To keep running in `DELETE` mode set `SUB_DECK_SQLITE_JOURNAL_MODE=delete` when starting the service (default `wal`, still `synchronous=FULL`). Data, ciphertext, `db-backup`, `db-restore` and `db-migrate` keep working after the switch.

## 6. Upgrade notes (Phase 4 to current)

The Chinese upgrade notes in [`docs/usage.md`](../usage.md) ("跨版本升级说明（Phase 4 → 当前版本）") are authoritative; this is the minimal English summary for upgrading from 4.39.0–4.41.0 or earlier:

- Back up first: follow the upgrade order — while the container is running create an online backup bundle with `db-backup` and verify it with `db-backup-verify` (exit code 0 required before it counts as a rollback point), then stop the service and back up `subdeck.db` together with its paired `secret.key` (a full cold backup also includes `substore/` and `victoriametrics/`).
- Built-in role tool/budget sync runs at startup and increments role `revision` (2 → 3 in total); pending `update_role_budget` proposals may fail with `target_revision_conflict` / `target_changed` and are not replayed, so re-submit them; edit forms opened before the upgrade may return 409 and need a refresh.
- Budget defaults changed to 20/50/600/400000 and hard limits to 50/200/1800/1000000 (range 1–50 / 1–200 / 1–1800 / 1–1000000); optional daily/monthly token quotas (`dailyTokens` / `monthlyTokens`, 0–1,000,000,000; 0 = zero quota, unset = unlimited) are enforced with HTTP 429 `agent_budget_exceeded`.
- The legacy AI assistant is gone (three old endpoints return 404 and writing the old settings keys returns 422); the only AI entry is the AI Workbench at `#/ai` (Settings → AI Workbench). Old assistant conversation history is not migrated.
- Migration 023 must run when upgrading from 4.38.0 or earlier (it was added in 4.39.0); rolling back to 4.38.0 or earlier requires restoring `subdeck.db` and `secret.key` as a pair from the same backup point (`db-restore.js --force`), and swapping the image alone is not enough for that rollback. Migrations apply automatically when the service starts and no manual migration step is needed (`db-migrate apply` only moves forward). Versions 4.39.1, 4.40.0, 4.41.0 and 4.42.0 add no migrations (all have 001–023), so rolling back from any of them to the previous version (including 4.39.1 → 4.39.0) is an image-only swap; data restore is only needed if the new version is confirmed to have damaged data (user confirmation required). The auto-run scheduler master switch keeps its previous value (off by default) across the upgrade.
- Upgrade order: while the container is running create a backup bundle and verify it with `db-backup-verify` (exit code 0 required, otherwise do not upgrade) → stop the service → copy the cold backup after stopping and before starting the new image → start the new image (migrations apply automatically at startup; no manual `db-migrate apply`) → smoke test (`/health` version, login, a public link, AI gateway, monitoring) → on failure stop: if the upgrade added a migration (e.g. from 4.38.0 or earlier to 4.39.0+), restore the rollback point, start the previous image and smoke test again (never roll back such an upgrade by swapping the image alone); if the upgrade added no migration (e.g. 4.42.0 → 4.41.0, 4.41.0 → 4.40.0, 4.40.0 → 4.39.1, 4.39.1 → 4.39.0), just start the previous image and smoke test again, keeping the rollback point backups and restoring them only if data damage is confirmed (user confirmation required). Features or fields added in the new version may be unrecognized by the older image: an older image may drop newer fields on save (e.g. 4.39.x drops `fullConfig.templates` when an aggregate is saved), so avoid editing such objects on the older version or export them first (see the rollback and migration notes in `docs/usage.md`).
- A rollback point has three parts and is incomplete without any of them: an online bundle that passed `db-backup-verify` (paired `subdeck.db` + `secret.key`), a cold copy taken after stopping and before switching, and the previous image tag/digest. Keep at least the last 3 rollback points; nothing is pruned automatically.
- `db-backup-verify` proves the bundle is complete and that `secret.key` matches `manifest.json`; whether the ciphertext really decrypts with that key is verified by a restore (and by service startup), so a drill must include one restore. The step-by-step backup/restore drill is in `docs/usage.md` ("备份恢复演练").
- `db-migrate apply` only moves forward: an older migration directory against a database that already applied a newer migration is rejected (exit code 1, missing migration file), which is the mechanism behind "rollback cannot be done by swapping the image alone" when the rollback crosses a version that added migrations.
- External MCP, full-config links, QR codes and other registered limitations are listed in `docs/usage.md`, `docs/ai-workbench-mcp.md` and `docs/tech-debt.md`.

## 7. Rollback

- Rollback starts the previous release image. When the rollback crosses a version that added migrations, restore `subdeck.db` and `secret.key` from the same backup point as a pair before starting it (an older image refuses to start when it meets a newer unknown migration); when the upgrade added no migration (e.g. 4.42.0 → 4.41.0), starting the previous image alone is enough. See the upgrade notes above and "回滚与迁移" in `docs/usage.md` for version-specific rules.
- **Stop the container/service before restoring.** Never restore into a live data directory.
- If a 3.0 data directory already exists, restore the whole backup:

```bash
# Host-side restore (data directory outside the repository)
node dist/scripts/db-restore.js --backup <BACKUP_DIR> --data-dir <DATA_DIR> --force

# Inside the default Compose layout (/data) run as the node user and allow the data root
docker exec -u node <container> node /app/scripts/db-restore.js \
  --backup <BACKUP_DIR> --data-dir /data --force --allow-data-root
```

`--allow-data-root` only lifts the container data-root `/data` restriction; the repository `data/` directory, system directories and the filesystem root remain rejected. Restore validates the path, target state and `--force` before changing any directory permissions; without `--force`, restoring into a directory that already holds `subdeck.db` or `secret.key` exits with code `2`, leaves directory permissions and file bytes unchanged and creates no `backups/` or temporary directories. With existing data, `--force` is required: it first checks the backup and existing target database for foreign-key conflicts, creates a `backups/pre-restore-*` copy, clears stale `-wal`/`-shm`/`-journal` files, then atomically replaces the database and key. While running, the service holds a `.subdeck.lock` lifecycle lock in the data directory; `db-restore.js` (including `--recover-rollback`) acquires the same lock non-blocking before changing target permissions or files, and `db-migrate.js apply` acquires it before applying migrations (waiting briefly up to `busy_timeout` for a short-lived holder); both exit with code `1` if a service or another process still holds it, so stop the service first (if no service is running and a stale lock from an old container/host remains, remove `DATA_DIR/.subdeck.lock` manually and retry). A foreign-key conflict in the backup or old database fails closed before any change; there is no ignore switch. Normal failures after replacement starts restore the previous database, key and sidecars byte-for-byte and clean up temporary copies. If that automatic rollback also fails, the command exits non-zero and reports that recovery is incomplete and requires manual handling, keeping restricted `.rollback-<stamp>-*` and `backups/pre-restore-*` copies with a locatable backup identifier (no secrets in logs or errors). Manual recovery: stop the service, verify the kept copies (`SHA256SUMS`/`manifest.json` and DB/key pairing), choose a stamp if several exist, then run `node dist/scripts/db-restore.js --recover-rollback <DATA_DIR> --data-dir <DATA_DIR> --force [--rollback-stamp <stamp>] --allow-data-root`; alternatively restore the same backup point with `--backup`. `--recover-rollback` restores the database together with any kept `-wal`/`-shm`/`-journal` sidecars, validates integrity/foreign keys/key pairing/row counts with WAL included, saves the current target files byte-for-byte under `backups/pre-restore-recover-*` before replacing them, rolls the target back if replacement or verification fails, and keeps the source `.rollback-*` copies. Start the service and verify integrity, foreign keys, login and keys before removing kept copies.

- Image rollback alone is not sufficient when the rollback crosses a version that added migrations (e.g. rolling back from 4.39.0 or later to 4.38.0 or earlier, which crosses migration 023): restore the matching database and key as a pair.
- If startup or a migration fails, the new image does not start; treat the upgrade as failed and follow the failure branch of the upgrade order above (restore the rollback point when the upgrade added a migration; otherwise start the previous image). Each migration runs in its own transaction, so a failed migration does not leave a half-applied table, column, data row or migration record.
- Before rolling back, make sure the rollback point is complete (verified online bundle + cold copy taken after stopping and before switching + previous image tag/digest); the definition, retention and the backup/restore drill are in `docs/usage.md` ("回滚点定义与保留" / "备份恢复演练").

## 8. Multi-architecture builds

The published Docker Hub image supports `linux/amd64` and `linux/arm64`. The agent stage is pinned to `FROM --platform=$BUILDPLATFORM ... AS agent`, so it runs on the amd64 builder and cross-compiles both collector binaries; all other stages follow the target platform. Building arm64 on an amd64 host requires QEMU/binfmt support (for example `docker run --privileged --rm tonistiigi/binfmt --install arm64`). VictoriaMetrics is copied from its official multi-architecture image, and the Node.js base image supports both architectures. Node.js/Alpine and VictoriaMetrics base images are pinned by digest in the `Dockerfile`.

The commands below reuse `KEY_DIR`, `PUB` and the temporary `agent.key` generated in section 9. Generate them first if you start from this section.

Single-architecture verification build:

```bash
docker buildx build --platform linux/amd64 \
  --build-arg AGENT_TEST_BUILD=1 \
  --build-arg AGENT_TEST_PUBLIC_KEY_B64="$PUB" \
  --secret id=agent_signing_key,src="$KEY_DIR/agent.key" \
  --load -t sub-deck:dev .
```

Multi-architecture build pattern (requires a registry output):

```bash
docker buildx build --platform linux/amd64,linux/arm64 \
  --build-arg AGENT_TEST_BUILD=1 \
  --build-arg AGENT_TEST_PUBLIC_KEY_B64="$PUB" \
  --secret id=agent_signing_key,src="$KEY_DIR/agent.key" \
  --output type=image,push=true \
  -t z499738316/subdeck:<version> .
```

## 9. Collector signing paths

The image build always requires the BuildKit secret `agent_signing_key`; an unsigned collector build fails.

### Development/test build

```bash
KEY_DIR=$(mktemp -d)
openssl genpkey -algorithm ed25519 -out "$KEY_DIR/agent.key"
chmod 600 "$KEY_DIR/agent.key"
PUB=$(openssl pkey -in "$KEY_DIR/agent.key" -pubout -outform DER | tail -c 32 | base64 -w0)
docker build \
  --build-arg AGENT_TEST_BUILD=1 \
  --build-arg AGENT_TEST_PUBLIC_KEY_B64="$PUB" \
  --secret id=agent_signing_key,src="$KEY_DIR/agent.key" \
  -t sub-deck:dev .
rm -rf "$KEY_DIR"
```

- The temporary key is generated outside the repository and passed only as a BuildKit secret.
- Collectors built with `AGENT_TEST_BUILD=1` embed the test public key. Automatic upgrade is unavailable for them; this build is not for production release.

### Official release build

- Use a repository-external Ed25519 private key with mode `0600`, owned by the release operator.
- Mount it read-only as the BuildKit secret `agent_signing_key` (`--secret id=agent_signing_key,src=<key-file>`). Do not copy it into the image, do not pass it through `ARG`/`ENV`, and never commit it.
- The signing key must match the production public key embedded in `agent/upgrade_trust.go`; the build asserts this.
- Official builds are performed only by maintainers, with `VERSION` and `REVISION` build arguments.
- This repository does not sign or push a production image without an explicit maintainer release.

## 10. Non-root execution

- The image entrypoint starts as root only to validate `DATA_DIR` (absolute, under `/data` by default, no `/`, `.` or `..` segments), create it, fix ownership of the resolved path and prepare the optional `PROXY_SOCKET` under `/run/subdeck-proxy`. The allowed roots can be narrowed or replaced with `SUB_DECK_DATA_ROOTS` / `SUB_DECK_PROXY_SOCKET_DIRS` (colon-separated absolute paths).
- It then runs the application as the unprivileged `node` user through `su-exec`.
- PID 1 is the `subdeck-vm-start` supervisor; with `VM_ENABLED=0` it directly executes Node.
- The application creates the proxy socket with mode `0666` so nginx workers running as another user can connect.

## 11. OCI labels

The image sets the following OCI labels:

| Label | Value |
| --- | --- |
| `org.opencontainers.image.title` | `Sub-Deck` |
| `org.opencontainers.image.description` | `Self-hosted subscription aggregation and AI gateway console` |
| `org.opencontainers.image.source` | `https://github.com/z499738316/subdeck` |
| `org.opencontainers.image.licenses` | `AGPL-3.0-only` |
| `org.opencontainers.image.version` | `VERSION` build argument |
| `org.opencontainers.image.revision` | `REVISION` build argument |

## 12. Image signing, SBOM and provenance (keyless)

Release images are signed with **Sigstore keyless** via GitHub Actions OIDC; no long-lived signing private key or extra repository secret is stored. The repository secrets remain `DOCKERHUB_USERNAME`, `DOCKERHUB_TOKEN` and `AGENT_SIGNING_KEY`; `AGENT_SIGNING_KEY` is used only as the BuildKit secret for collector builds and is never reused for image signing.

- **Digest binding**: every signature and verification refers to the immutable image digest `z499738316/subdeck@sha256:<digest>` (the multi-architecture index digest). Tags such as `latest` or the version number are movable references and are not signed.
- **Workflow shape**: `docker-publish.yml` keeps top-level `permissions: contents: read`; `workflow_dispatch` is rejected unless `github.ref` is `refs/heads/main`, and push triggers must be SemVer `v*` tags. A read-only `license-check` job runs `npm ci --ignore-scripts` and `npm run licenses:check`, and produces the CycloneDX SBOM artifact. The `publish` job depends on it, pushes the image with `provenance: true` and `sbom: true`, and exports the pushed digest (validated as `sha256:` plus 64 lowercase hex characters). A separate `sign` job depends on `publish`, requests `id-token: write` at job level only, signs the digest with `cosign sign --yes`, attaches a keyless-signed CycloneDX SBOM with `cosign attest --yes --type cyclonedx --predicate sbom.cdx.json`, and verifies both with the fixed repository workflow identity and issuer. Third-party actions (including `sigstore/cosign-installer` and `actions/download-artifact`) are pinned to full 40-character commit SHAs, the `cosign` binary release is pinned explicitly via `cosign-release`, and `actions/*` keeps the repository's major-version tag policy; SHA authenticity cannot be verified offline and must be checked before the first real release. The workflow has no `pull_request` trigger and no self-hosted runner.
- **Verification commands (read-only)**: install `cosign` and Docker `buildx`; no long-lived key is required, but verification needs read access to the registry and the public Sigstore transparency log.

```bash
cosign verify \
  --certificate-identity-regexp '^https://github[.]com/z499738316/subdeck/[.]github/workflows/docker-publish[.]yml@refs/(tags/v[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?|heads/main)$' \
  --certificate-oidc-issuer 'https://token.actions.githubusercontent.com' \
  z499738316/subdeck@sha256:<digest>

cosign verify-attestation --type cyclonedx \
  --certificate-identity-regexp '^https://github[.]com/z499738316/subdeck/[.]github/workflows/docker-publish[.]yml@refs/(tags/v[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?|heads/main)$' \
  --certificate-oidc-issuer 'https://token.actions.githubusercontent.com' \
  z499738316/subdeck@sha256:<digest>

docker buildx imagetools inspect --format '{{json .Provenance}}' z499738316/subdeck@sha256:<digest>
docker buildx imagetools inspect --format '{{json .SBOM}}' z499738316/subdeck@sha256:<digest>
```

- **SBOM/provenance binding**: the keyless-signed CycloneDX attestation statement must carry the same `subject[].digest.sha256` as the image digest. Buildx provenance and SBOM are verified from the signed OCI index: `docker buildx imagetools inspect --raw image@sha256:<digest>` returns the index; each platform manifest is referenced by an `attestation-manifest` entry annotated with `vnd.docker.reference.type=attestation-manifest` and `vnd.docker.reference.digest=<platform manifest digest>`, the attestation manifest subject equals that platform manifest digest and its layers carry SLSA provenance/SBOM predicate annotations, and `docker buildx imagetools inspect --format '{{json .Provenance}}' image@sha256:<digest>` must cover the layers of the corresponding platform manifest. `node scripts/verify-release-image.ts <image>@sha256:<digest>` wraps these read-only checks (injectable runner, no push/sign/login/write) and fails closed on missing index/platform/attestation bindings, legacy index-subject-only output, digest or subject mismatch, missing signature, identity/issuer mismatch, missing tools, timeout or network failure; it never reports success on incomplete evidence.
- **Failure, retry, rollback and push-before-sign residual risk**: any signature or attestation failure fails the workflow and the release is not announced; steps are fail-closed with no silent skip. Re-signing the same digest is idempotent; if OIDC, tools or network are unavailable, the workflow blocks and requires manual handling. There is no long-lived signing key to rotate or revoke. Residual risk: the `publish` job pushes the `:<version>` and `:latest` tags before the separate `sign` job signs and verifies the digest; if signing or verification fails, the workflow fails and the release must not be announced, but the pushed tags are not withdrawn automatically. Treat a release as valid only after the `sign` job and verification succeed; rollback is reverting the workflow change or, by a later release task with explicit user confirmation, withdrawing or correcting the image tag; transparency-log records remain.
- **Licenses check and SBOM scope**: the read-only `license-check` job runs `npm run licenses:check` before push/sign and generates the release CycloneDX SBOM with `npm sbom --omit=dev --sbom-format=cyclonedx`. The license inventory (`THIRD_PARTY_NOTICES.md`, enforced by `licenses:check`) covers the production npm dependency closure plus the `web/src` runtime import closure bundled into the image (including frontend packages that are devDependencies); the `npm sbom --omit=dev` SBOM covers only the production npm dependency tree and does not include the frontend bundling closure. The two scopes differ and must not be treated as equivalent: do not present the SBOM as a complete license inventory or the license inventory as the full SBOM component set. `licenses:check` remains the blocking license gate and stays green without new dependencies.

## 13. Troubleshooting

| Symptom | Action |
| --- | --- |
| Container exits with `DATABASE_NOT_EMPTY_UNMIGRATED` | The data directory contains an unmigrated 2.10.2 database; 2.10.2 and earlier have no direct upgrade path, so point `DATA_DIR` at a fresh directory. |
| `SECRET_KEY_MISSING` / `SECRET_KEY_INVALID` / `SECRET_KEY_MISMATCH` | Restore the matching `secret.key` from the same backup. Do not generate a new key over existing ciphertext. |
| Setup page is still shown | The administrator has not been created yet; complete setup before exposing the instance. |
| Login/audit logs show the proxy address | Set `TRUST_PROXY` (or use `PROXY_SOCKET`/`PROXY_SECRET`) and confirm the proxy sends `X-Forwarded-For`. |
| Subscription engine is not ready | The embedded Sub-Store bundle is missing or failed to start. Rules, TVBox, imports, the AI Workbench and the AI gateway still work; check `docker logs sub-deck`. |
| `8428` should not be reachable from the host | VictoriaMetrics listens only on container loopback; do not add a port mapping for it. |
