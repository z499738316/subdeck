---
status: current
owner: dev
updated: 2026-12-18
canonical_for: ["en-security"]
supersedes: []
---

# Security

This page describes the security model of the current Subdeck release and the deployment assumptions behind it. The Chinese documents [`docs/usage.md`](../usage.md) and [`docs/architecture.md`](../architecture.md) remain the source of truth; where behavior is not covered here, the code and tests are authoritative.

## 1. Threat model

Subdeck is designed for a single administrator on a single self-hosted instance:

- There is one administrator account and one security boundary. Anyone who can log in to the admin session can read and change all configuration, including encrypted secrets through the UI.
- There is no multi-tenancy, no role-based access control and no per-user isolation. Do not give accounts to untrusted users or expose the admin UI to the public internet without additional controls.
- Public aggregate, AI gateway, MCP, collector and status-page endpoints are separate from the admin session. Protect public endpoints with access tokens where the content is sensitive.
- Personal access tokens (PAT, 4.7.0) are optional automation credentials for the admin API. They cannot replace public aggregate, MCP, host `hk_` or status-page credentials, and they cannot manage their own lifecycle, change the admin password or disable 2FA.
- The administrator is trusted to configure notification targets, AI upstreams, MCP servers, monitoring targets and L1 restricted-transform plugins. Those configuration surfaces intentionally allow some private-network access (see section 8). Plugins are installed only by the administrator with an explicit risk acknowledgement; there is no signature or supply-chain verification, and any single-file ESM source may be installed.

Deployment assumptions:

- The instance is reached through an HTTPS reverse proxy with a valid certificate.
- The `8787` port is reachable only by the reverse proxy, not directly from the internet.
- The data directory and backups are readable only by the operator and trusted processes.
- The operator keeps the image and Node.js runtime up to date.

## 2. Transport and reverse proxy

- The application itself listens on plain HTTP. Terminate TLS at a reverse proxy such as nginx or Caddy.
- The application assumes it is mounted at the site root by default. Sub-path reverse proxying is supported when the frontend is built with `VITE_BASE_PATH` (for example `/subdeck/`) and the reverse proxy strips the prefix and forwards `X-Forwarded-Prefix`; health checks and public links then carry the prefix. The login Cookie `Path` remains `/`.
- `X-Forwarded-For` is ignored by default. Set `TRUST_PROXY` to the proxy address/CIDR/hostname, use `PROXY_SOCKET`, or use `PROXY_SECRET` with `X-Subdeck-Proxy-Token`. Otherwise every client appears as the proxy address and rate-limit/audit behavior is degraded.
- Only trusted proxy requests provide `X-Forwarded-Proto`; an untrusted header cannot force HTTPS-only behavior.
- `COOKIE_DOMAIN` may be set to share the login cookie between subdomains. Both sites must use the same protocol.

## 3. Authentication, cookies and secrets

- There is no default password. On a fresh instance the setup page asks the first visitor to create the administrator account and password. Complete setup before exposing the instance.
- `ADMIN_PASSWORD` is optional and, when set, synchronizes the administrator password on every container start. Environment variables are visible to anyone who can run `docker inspect`; remove it after setup or password recovery.
- The admin session uses an HTTP-only cookie with `SameSite=Lax` and `Path=/`. The `Secure` attribute is added when the request is HTTPS (direct TLS or trusted proxy `X-Forwarded-Proto: https`).
- Sessions are persisted in SQLite (`auth_sessions`) as SHA-256 token hashes; the plaintext token exists only in the cookie. Restarting the process does not invalidate sessions. Sessions have a 7-day TTL and expired rows are pruned periodically. Logout, password change (which invalidates every session) and explicit session revocation delete the stored rows. Upgrading from 2.10.2 still requires one fresh login because the old process-memory sessions cannot be migrated.
- TOTP two-factor authentication (2FA) is optional and configured from Settings. The TOTP secret is a 160-bit Base32 secret stored encrypted with AES-256-GCM in `settings` (`auth_2fa_secret_cipher`; a pending setup secret uses `auth_2fa_pending_cipher`). The setup secret and otpauth URL are shown once; the stored secret is never returned again. Enabling returns 10 single-use recovery codes (16 Base32 characters each) once; only HMAC-SHA256 hashes keyed with `secret.key` are stored (`auth_2fa_recovery`), and each code is marked used after redemption. With 2FA enabled, password login does not create a session: it returns a challenge signed with HMAC-SHA256 using `secret.key` and valid for 5 minutes. A challenge is single-use and is invalidated after 5 failed code attempts; TOTP replay is prevented by rejecting codes at or before the last accepted time step. The second login step (`POST /api/v1/auth/login/2fa`) accepts a 6-digit TOTP code (RFC 6238, 30-second step, ±1 step) or a recovery code. Disabling 2FA requires the current password plus a valid TOTP or recovery code; changing or re-enabling 2FA while it is enabled requires disabling it first. 2FA has fail closed behavior: if `secret.key` is missing or the stored ciphertext cannot be decrypted, setup returns `409 two_factor_unavailable`, and login for an account with 2FA enabled returns `503 two_factor_unavailable` without creating a session (it never falls back to password-only login).
- Passwords are stored as hashes, not plaintext.
- Personal access tokens (PAT, 4.7.0) authenticate the admin API with `Authorization: Bearer pat_<48 base62>`. Only a SHA-256 hash is stored in `pat_tokens`; plaintext is shown once in the create response and never returned by list, audit, logs, errors or the UI. Tokens can be `readonly` (GET/HEAD only) or `readwrite`, expire after an optional 1-365 days, and are revoked immediately. Any `Authorization` header on a protected `/api/v1` route enters the PAT channel; invalid, expired, revoked or malformed tokens return 401 and never fall back to the session cookie. PAT requests do not create, refresh or clear sessions and do not set cookies. All PATs, including `readwrite`, are rejected on high-sensitivity session-only routes: backup export, every secrets reveal, token/access-key create/rotate/delete (MCP, hosts, aggregates, status page, PAT itself), host install script/offline package/install link/install command, profile plaintext downloads, protected link generation (aggregate/subscription links containing stored access tokens), MCP plaintext export, subscription access-token writes, credential-outbound test/check endpoints (AI, resource keys, notification channels, MCP check/test-call, book-source checks), MCP server/aggregation create/update/delete (including members), built-in MCP tools management (`GET/PUT /api/v1/mcp/tools`, `POST /api/v1/mcp/tools/actions/reset`) and server/aggregation tools list read/refresh, password and 2FA changes, and access-token management. PAT authentication failures are counted per IP (30/60s) and successful requests are limited per token (600/60s) and per IP (1200/60s); counters are process-local and reset on restart. The database query failing is a 500 fail-closed, not a 401.
- `DATA_DIR/secret.key` is a 32-byte AES-256-GCM key used for AI provider keys, AI assistant keys, notification channel configuration, resource version payloads, host tokens, service-monitor targets/summaries, status-page tokens, MCP server/aggregation configuration, aggregate access keys, subscription access tokens, TOTP 2FA secrets (including the pending setup secret) and off-site backup WebDAV credentials. It is also used as the HMAC-SHA256 key for recovery-code hashes, 2FA login challenge signatures and aggregate access-key digests, and to derive the video task signing key. Aggregate and MCP aggregate version snapshots are redacted plaintext (shared structured redaction with fail-closed handling for detected residual sensitive forms, covering known structured forms only; the database stores the internal placeholder `⟦••••⟧`, displayed and hashed as `••••`), contain no access keys, tokens, budget or member credentials, and do not depend on `secret.key`. The `aggregate_access_keys.key_cipher` column is ciphertext only; the key digest is an HMAC-SHA256 bound to `secret.key`, and the key hint stores only a short mask. The legacy `aggregates.access_token` column is migrated once at startup (including hidden subscription links) into `aggregate_access_keys`; once migration succeeds the old column is cleared to NULL and is never written or read for plaintext authentication (the column is kept only for schema compatibility). Hidden-link creation and rotation write only `aggregate_access_keys` and clear the old column. If `secret.key` is missing, unmigrated rows keep the old value only for a later retry and fail closed as zero-key (404) with no runtime legacy fallback; adding the key and restarting retries migration. Explicit legacy `accessToken` writes synchronize the key table without persisting plaintext.
- `secret.key` and `subdeck.db` must be backed up together. Anyone who obtains both can decrypt the saved ciphertext; backups are sensitive and should be protected accordingly.
- API responses never return saved provider keys or notification secrets in plaintext. Lists show masked values; editing a saved key does not echo it back.
- Losing `secret.key` is not a security bypass: existing ciphertext becomes unreadable and affected features return errors instead of silently generating a new key. An empty database does not create `secret.key` automatically; writes that need encryption fail closed until a matching key is restored or provisioned.

## 4. CSRF and request validation

- Non-`GET`/`HEAD` requests to `/api/v1` are checked against the `Origin` header and, when present, `Sec-Fetch-Site`.
- The check accepts same-origin browser requests and non-browser clients without an `Origin` header; cross-site browser requests with a conflicting `Origin` are rejected with `403 csrf_origin_mismatch`.
- `Host` and `Origin` must be well-formed; userinfo, paths, queries and multiple values are rejected. Untrusted `X-Forwarded-Host`/`X-Forwarded-Proto` values are ignored.
- Request bodies and queries are parsed with size and shape limits. Normal bodies are limited to 8 MiB; AI gateway bodies are limited to 32 MiB.
- PAT write requests skip the CSRF token (a PAT is not an ambient browser credential) but still require the same `Origin`/`Sec-Fetch-Site` check. Cookie-authenticated writes keep the exact CSRF and Origin behavior described above.
- Public aggregate endpoints are not CSRF-protected because they are token-protected, read-oriented protocol endpoints; they are subject to their own access-token and rate checks.

## 5. Security headers

All responses include:

- `X-Content-Type-Options: nosniff`
- `Referrer-Policy: no-referrer`
- `X-Frame-Options: DENY`
- `Permissions-Policy` with a restrictive default

HTML responses additionally receive a Content Security Policy with `default-src 'self'`, `script-src 'self'`, `frame-ancestors 'none'` and related restrictions (inline styles are allowed because the UI uses them). HSTS is emitted only when the request is HTTPS and the proxy is trusted; the application does not emit HSTS on plain HTTP or on untrusted forwarded headers.

## 6. Rate limiting and lockout

- Login attempts are limited per client IP: at most 6 in-flight password checks per IP; after 6 consecutive failures the IP is locked for 1 minute. The check is applied before password verification so concurrent attempts cannot bypass the lock.
- The TOTP second login step uses a separate per-IP attempt bucket with the same limits (at most 6 in-flight checks, 6 consecutive failures lock the IP for 1 minute); a successful password step does not clear this bucket. `/api/v1/auth/login/2fa` also has a 20 requests/minute per-IP route limit. 2FA setup, enable and disable are separately limited to 5, 10 and 5 requests/minute per IP. Challenge consumption and failure counters are process-local and reset on restart.
- Selected API routes and public download/install endpoints have per-route limits. Responses use `429` with `Retry-After`.
- PAT traffic has its own fixed 60-second windows: 600 requests per token, 1200 per IP, and 30 failed authentications per IP (checked before the database lookup, so a full failure bucket also blocks a valid PAT from the same IP). Cookie sessions are not counted. The PAT rate limit stacks with route-level limits.
- There is no global API-wide rate limit. A deployment exposed directly to the internet relies on the reverse proxy or an external gateway for overall request shaping.
- Rate limits are keyed by client IP (or by a hashed authorization value where the route is subject-keyed). Behind a proxy, configure `TRUST_PROXY`/`PROXY_SOCKET`/`PROXY_SECRET` correctly; otherwise all clients share one bucket.

## 7. Public endpoints and CORS

- Public aggregate endpoints (`/rules/*`, `/tvbox/*`, `/booksource/*`, `/sub/*`, `/profile/*`, `/opml/*`, `/raw/*`), the AI gateway (`/ai/*`), monitoring endpoints (`/api/v1/host/*`, `/install/*`, `/status/*`) and MCP endpoints are reachable without the admin session.
- Access tokens can be supplied as `?token=`, `X-Access-Token`, or for the AI gateway as `x-api-key`/`Authorization: Bearer`. The AI gateway requires an access token.
- Each visible aggregate can hold up to 20 named access keys with enable/disable, rotation and deletion. Disabling, deleting or rotating a key takes effect on the next request; in-flight requests finish. Key lists return only name, remark, mask, state and usage counters; the full secret or protected link is returned once on create/rotate and on an explicit copy action (`no-store`, audited without the value).
- AI aggregate keys can set per-key RPM, TPM and concurrency limits. Quota is off by default; when exceeded the gateway returns 429 with `Retry-After` and one of `ai_rpm_exceeded`, `ai_tpm_exceeded`, `ai_concurrency_exceeded`. Quota counters are process-local, cleared immediately when the quota is disabled or the key is deleted, and reset on restart.
- Access logs for authenticated public requests record the key id and name only, never the secret or mask; historical log rows keep the id/name after the key is deleted.
- Public aggregates return CORS `Access-Control-Allow-Origin: *` so browser-based clients can read them. Do not put confidential data in an aggregate unless it has an access token.
- Tokens placed in URLs can appear in browser history, reverse-proxy logs, CDN logs and screenshots. Prefer request headers where the client supports them.
- Disabled, expired, missing or wrong-token public aggregates return `404` with `Cache-Control: no-store`; disabled MCP aggregates return `403 endpoint_disabled`. Public responses support ETag/304 for caching.
- Subscription aggregates may contain node credentials; anyone with the link can read the content when no token is configured.
- The AI gateway logs do not store upstream API keys, request bodies, prompts or authenticated upstream URLs; they do store metadata such as aggregate/model name, request ID, status and usage.
- Optional AI request sampling (4.11.0) is off by default. When enabled it stores only whitelisted, redacted metadata (request ID, aggregate/resource names, models, protocol/endpoint, candidate/attempt counts, upstream/client status, latency, token counts, request counters, normalized stop reason and error category) with a 1–72 hour retention and a 20,000-row cap. It never stores prompts, response bodies, SSE frames, tool names/arguments, media bytes, Authorization/Cookie values, access keys, upstream key identifiers, IP addresses, User-Agents or upstream URLs. Configuration, samples and clear are Cookie-session only; PATs receive 403. Samples live in the main SQLite database and therefore remain in DB/WebDAV backups until overwritten; the retention window applies to the live database only.

## 7.1 Legacy cleanup and invalidated IDs

Startup performs a one-time, idempotent cleanup of legacy data; old formats are intentionally not migrated:

- **Video task IDs**: only v2 signed IDs (`sdv1.<payload>.<sig>` bound to the aggregate, resource, model row and public name) are accepted. Legacy v1 signatures, old video tasks/links, cross-aggregate or tampered IDs, and IDs whose resource/row/aggregate changed return `404` (video task not found) without contacting upstream; old IDs are not migrated. Missing `secret.key` returns a fixed `503`.
- **TTS configuration**: for a valid `provider`, `protocol=sse` is rewritten to `http-chunked` and deprecated/unknown keys (including old single-vendor keys such as `speaker`) are stripped while the resource stays enabled. Resources with a missing/invalid `provider`, unparseable config or legacy `volc-tts` endpoints keep their data but are set to `enabled=0` and marked as needing provider reconfiguration; the administrator must choose a valid provider, save, and re-enable manually. Saves replace the whole TTS config object; omitted/empty optional fields reset to defaults.
- **Notification channels**: as described in section 8, legacy channel types and dedupe state are removed; delivery history stays read-only and no delete/convert entry exists for legacy types.

## 7.2 L1 restricted-transform plugins

- L1 plugins expose only one pure data-transform hook for public rule aggregate output (`rules.output.transform`). Plugin management (`/api/v1/plugins*`, 10 operations) is available only to the administrator cookie session with CSRF; every PAT (readonly and readwrite) receives 403 and writes `pat.write_denied` (`reason=cookie_only`). Write and dry-run routes are rate limited; install, update and enable require an explicit `acknowledgeRisk: true`, while dry-run accepts only `{content, contentType?, format?}` (extra keys return 422).
- Plugin source is a single-file ESM module stored in SQLite (`plugins` table, migration `010`) together with bindings (`plugin_aggregate_bindings`) and persisted state (`enabled`, `autoDisabled`, `lastError`). Source text is plaintext in the database and therefore in backups; never put secrets in plugin source, names or descriptions. No plugin files are stored under `DATA_DIR`.
- Each execution runs in a separate Node.js child process with the Node 26 permission model (`--permission`): no network, fs write, child process, worker, addons, FFI or inspector permissions; `--allow-fs-read` is limited to the exact reviewed runner file and the single materialized plugin file for that execution (never a directory). Before loading plugin source the runner disables `process.kill`, `process._kill`, `process._debugProcess` and `process._debugEnd` as non-writable and non-configurable (fixed error messages without internal details), so plugins cannot signal the host or other processes or use debugger/inspector control entry points; opening `node:inspector` and `process.binding`/`_linkedBinding` are denied by the permission model. The child gets an empty temporary working directory, a minimal fixed environment (no host secrets, `DATA_DIR`, tokens, proxies or `NODE_OPTIONS`) and a random per-execution nonce over a bounded request/response protocol; stdout/stderr are discarded with bounded reads. `node:vm`, in-process evaluation or worker threads are not used as isolation, and runtime capability detection fails closed when the permission model is unavailable.
- Limits: 2 s wall-clock timeout including spawn and IPC, 64 MiB heap (`--max-old-space-size=64`) plus parent RSS monitoring that kills above 256 MiB, 4 MiB UTF-8 input/output bounds (dry-run input 256 KiB), and concurrency pools of 4 globally / 2 per plugin with immediate fail-open on busy. Timeouts, crashes, oversized output and shutdown kill the process group and clean temporary files; no orphan processes remain.
- Public rule output remains fail-open: any timeout, crash, invalid/oversized output, oversized input, runner error, busy state or disabled plugin returns the original body, status, headers and ETag; plugin errors, source, messages and internal paths never reach public responses, logs or audit details. Ten-minute consecutive failure windows and failure log throttling are in-memory (injectable clock, cleared on restart); three consecutive public failures within the window atomically auto-disable the plugin with one redacted `plugin.auto_disable` audit. Dry-run, busy and shutdown-cancelled requests do not count.
- Audit actions for install, update, bindings update, enable, disable, auto-disable, uninstall and dry-run test use a strict detail whitelist without source, input/output content, credentials or internal paths. Public rule responses and access-log fields remain unchanged; no plugin result is cached.
- Known limitations: Node permission model isolation is defense-in-depth inside a child process running as the same OS user; it is **not kernel-level isolation or a strong sandbox** and must not be described as an absolute escape-proof boundary. Under the same OS user, non-signal process interactions such as `os.setPriority` changing scheduling priority are not blocked. There is no plugin signing, provenance or dependency bundling, and L2 general plugins (marketplace, remote install, auto-upgrade, arbitrary hooks/capabilities) are not supported. Plugin management is intentionally not exposed as AI assistant or built-in MCP tools.

## 8. SSRF and outbound request boundaries

Subdeck has several outbound request surfaces with different trust rules. The administrator is trusted to configure targets; the goal is to prevent a compromised or misconfigured target from reaching unexpected infrastructure, not to restrict the administrator's own choices.

All fetch-based HTTP(S) egress goes through one undici transport (4.12.0). Address checks and the TCP/TLS connection share the same DNS answer: the validated address set is pinned to the connection via a per-request `lookup`, redirects are re-validated and pinned per hop, and a failed lookup or private result fails closed. TLS SNI/Host and certificate verification are preserved, URL hostnames are never rewritten to IPs, and no proxy agent or global dispatcher is installed.

- **AI upstreams**: loopback and private-network addresses are explicitly allowed (for example a local Ollama or LM Studio server). Only `http`/`https` is accepted, URLs with credentials are rejected, and redirects are never followed automatically, so a provider key cannot be forwarded to another host. Every request revalidates the address.
- **Notification channels**: only generic webhooks and email (SMTP) are supported. Legacy chat-app channel types and their dedupe state are deleted once at startup; the admin API/UI never display, decrypt or return `maskedTarget` for them, residual legacy rows behave as 404, there is no delete/convert entry, and delivery paths reject them and never send. Delivery history stays read-only with channel-name snapshots. Webhook targets allow loopback/private addresses by default; redirects are limited to 5 hops and validated per hop, and cross-origin redirects drop custom auth headers, signatures and timestamps. SMTP supports implicit TLS and STARTTLS; when a password is configured, plaintext authentication requires an explicit opt-in.
- **Third-party import and source sync**: link imports and scheduled source/TVBox/book-source updates block loopback, private, link-local, CGNAT, unspecified, multicast and broadcast addresses, including DNS results, and re-check every redirect.
- **Health checks**: book-source, proxy-subscription and TVBox/live-source checks only fetch network metadata. They block loopback/private/link-local/CGNAT targets, re-check redirects, and store only host, status, timing and reason codes, not full URLs or sensitive headers.
- **Service monitoring**: private-network targets are allowed, but cloud metadata endpoints (including well-known link-local and provider metadata addresses and hostnames), loopback, link-local, unspecified, multicast and broadcast addresses are always rejected. The metadata check takes precedence over the private-network allowance; DNS answers and every redirect are re-checked.
- **MCP upstream servers**: each server has an explicit `allowPrivate` setting. Private access is off by default; when enabled, URL protocol and credential checks still apply.
- **AI assistant fetch tool**: blocks private and cloud-metadata addresses and re-checks redirects. The assistant cannot bypass the same boundaries as the underlying tools.
- **Automated backup WebDAV**: HTTPS only, no userinfo/query/fragment. The host must resolve to public addresses only (loopback, RFC1918, link-local, CGNAT, multicast, reserved, cloud metadata and `localhost`/`.local`/`.internal`/`.lan` are rejected); DNS is re-resolved and the connection pinned for every request. Redirects are re-checked per hop; cross-origin or HTTP downgrade redirects fail as `unsafe_redirect` and never receive the Basic credentials. The implementation deliberately does not reuse the fake-IP exception used by other import/check surfaces.

## 9. Logging and data exposure

- The structured logger redacts credential-like keys and sanitizes URL query strings and userinfo. Logs do not contain API keys, passwords, session tokens or full notification URLs.
- Access logs, audit logs and gateway logs store metadata needed for operations (route, status, timing, request ID, object name, host). They do not store request bodies, prompts, provider keys or authenticated upstream URLs.
- Notification messages contain object names, hosts and error categories only; they do not include full URLs, tokens or subscription contents.
- Health-check and monitoring records store hosts, reason codes, status and timing, not full source URLs or headers.
- Automated backup encryption uses `BACKUP_PASSPHRASE` only. The passphrase is never stored in the database, settings, backup package, logs, audit records, notifications, URLs or browser storage; the settings API only reports `configured`, `missing` or `invalid`. A missing or weak passphrase fails the run instead of silently producing an unencrypted package.
- WebDAV credentials are encrypted with `secret.key`; the API returns only whether a username/password is configured. Remote uploads use a temporary object and a final rename, never overwrite existing objects, and remote deletion is restricted to the configured origin, directory and backup filename prefix. There is no connectivity test endpoint, so the WebDAV surface cannot be used as a general-purpose probe.
- The data directory still contains the database, ciphertext, password hash and `secret.key`. Protect it like a credential store.
- Avoid putting secrets or personal data in resource/aggregate/model names; names are displayed in the UI, audit logs and notification titles.

## 10. Vulnerability disclosure

Please do not open a public issue for a security vulnerability.

- Preferred: use GitHub Security Advisories for the repository at `https://github.com/z499738316/subdeck`.
- Email: `godofwar@gow.cc`.
- Include the affected version, deployment mode (Docker/local), steps to reproduce, impact and any suggested fix. Do not include production credentials, real customer data or live tokens.
- The maintainers will acknowledge the report and coordinate a fix and disclosure. There is no bug bounty program.

## 11. Supported versions

- Security fixes are provided for the current 4.23.x line. The support window, version semantics and deprecation process are defined in the Chinese release policy [`docs/release-policy.md`](../release-policy.md); only the current `major.minor` line is supported and no parallel LTS branch is maintained.
- Pre-release builds are suitable for evaluation and controlled self-hosting, not for high-assurance production without an operator risk decision.
- Older versions are not supported after the supported upgrade path is published.

## 12. Source code and AGPL-3.0

Subdeck is licensed under AGPL-3.0-only. The corresponding source is available at `https://github.com/z499738316/subdeck`. If you run a modified version as a network service, section 13 of AGPL-3.0 requires you to offer the corresponding source to the users of that service. Security fixes should be contributed upstream when possible.

## 13. Known limitations

- No RBAC, multi-tenancy or per-user permissions. TOTP two-factor authentication is available but disabled by default; the single administrator account is the security boundary.
- No global API rate limit; only selected routes have per-route limits.
- Public aggregate and AI gateway endpoints use CORS `*`.
- Access tokens may be placed in URLs and can leak through logs, history or screenshots.
- AI upstreams and some notification/MCP targets intentionally allow private-network access when configured; do not treat Subdeck as a network segmentation boundary.
- MCP WebSocket (`ws`/`wss`) upstream connections validate the target and then pin the connection to the validated addresses through a per-connection undici dispatcher; `wss` keeps the original hostname for Host/SNI with certificate verification enabled, so post-validation DNS rebinding cannot redirect the connection to a private address.
- An externally configured Sub-Store API URL (`SUBSTORE_API_URL`) is treated as administrator-trusted and is not subject to private-network rejection; it is still resolved once and pinned per request.
- Outbound HTTP(S) proxy environment variables (`HTTP_PROXY`/`HTTPS_PROXY`/`ALL_PROXY`) are not supported or read; route traffic through a TUN/intercepting proxy if needed.
- Per-key AI quota counters are in-process only; multiple replicas or restarts count independently, so quota is not a hard cross-instance guarantee.
- Sessions are stored in SQLite and survive process restarts, but only a single instance is supported. Login/2FA rate-limit counters, PAT rate-limit counters, AI quota counters and 2FA challenge state are process-local and reset on restart; horizontal scaling or multiple replicas are not supported.
- The web UI and built-in operational messages are currently Simplified Chinese only.
- L1 plugin isolation relies on the Node.js permission model in a child process under the same OS user, not on kernel-level sandboxing; non-signal same-user interactions such as `os.setPriority` are not blocked; plugin packages are not signed, administrators may install arbitrary single-file source, and plugin source is stored in plaintext in SQLite and backups.
- The application stores encrypted secrets that are decryptable by anyone with the data directory and `secret.key`; filesystem permissions and backup handling are part of the security boundary.
