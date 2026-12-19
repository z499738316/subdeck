# Subdeck (Sub-Deck)

Subdeck is a self-hosted subscription aggregation and AI gateway console. It manages proxy rules, TVBox sources, Legado book sources, proxy subscriptions, AI models, MCP endpoints and host/service monitoring in one instance, and publishes fixed public URLs for clients such as Nikki/mihomo, TVBox, Legado/Reader and Claude Code/CC Switch.

Current version: **4.24.0** (source of truth: `package.json`).

- One Node.js process, one Docker image, SQLite storage. Runtime dependencies are declared in `package.json` `dependencies` and governed by lockfile parity, runtime import resolution (declared dependencies or `node:` builtins only), license/notice/SBOM/`npm audit`/public-tree checks and production-image dependency checks; see `docs/dependency-decisions.md`; the default entry point is Fastify.
- React 19 + Vite + Tailwind CSS v4 frontend with dark/light themes and a usable 390px mobile layout.
- Built-in MCP server, AI gateway (Anthropic Messages and OpenAI Chat Completions/Responses protocols) and a web AI assistant.
- The web UI is currently Simplified Chinese only. English documentation is intentionally limited to this README and the deployment/security pages (the minimal set defined by the Chinese i18n policy); all other documentation, operational messages and the API reference are Chinese. See [`docs/i18n-policy.md`](docs/i18n-policy.md).

## Overview

Subdeck is designed for a single administrator on a single self-hosted instance. The admin UI is served from the site root and uses a cookie session; public aggregates, AI gateway endpoints and MCP endpoints are exposed separately and can be protected with access tokens. Data lives in one `DATA_DIR` (`/data` in the container) and consists of a SQLite database plus an optional `secret.key` (32 bytes, AES-256-GCM) used for encrypted secrets: AI assistant key, AI model upstream keys, notification channel configuration, resource version payloads, aggregate access keys, subscription access tokens, MCP server/aggregation configuration, host tokens, service-monitor targets/summaries, status-page token, TOTP secrets and off-site backup WebDAV credentials; it is also the HMAC key for recovery-code hashes, 2FA login challenges, access-key digests and deriving the video task signing key. Aggregate and MCP aggregate version snapshots are redacted plaintext (shared structured redaction with fail-closed handling for detected residual sensitive forms, covering known structured forms only; the database stores the internal placeholder `⟦••••⟧`, displayed and hashed as `••••`), contain no access keys, tokens, budget or member credentials, and do not depend on `secret.key`. An empty database does not generate `secret.key` automatically: writes that need encryption fail closed when the key is missing or mismatched, and existing ciphertext requires restoring the paired key from backup (or provisioning a 32-byte `0600` key for a new instance before the first encrypted save). `secret.key` and the database must be backed up together.

Resources are aggregation sources only. They no longer have resource-level public URLs or access tokens; publishing always happens through an aggregate. Old resource-level paths return `404` by design.

## Features

- **Resources**: proxy rules, Legado book-source cleanup and TOC rules, TVBox sources, Legado/Reader book-source bundles, OPML lists, AI model resources and generic files. Supports third-party link import, scheduled sync, online editing, version history and one-click restore.
- **Aggregates**: subscriptions, rules, TVBox, book-source subscriptions, files (OPML/raw), AI aggregation (one URL, multiple model types), profile bundles and dedicated MCP aggregation. Fixed public paths with enable/disable, access tokens and ETag/304 support. Rule and sub-source providers inside profiles and TVBox aggregates use the aggregate's own path and token.
- **AI gateway**: `/ai/<slug>` exposes the 8 model types (chat, embedding, rerank, TTS, ASR, image, video and moderation) through one address; model rows accept 11 built-in endpoint/protocol presets (OpenAI Chat Completions, Responses, Responses Compact, Anthropic, Embeddings, Rerank, Speech, Transcriptions, Images, Video and Moderation); see [`docs/ai-model-types.md`](docs/ai-model-types.md). Targets map to model rows with primary/backup or regular modes (higher priority first, weighted peers), failover, cooldown, SSE streaming, tool calls, `/v1/models`, `count_tokens`, budgets and usage logs.
- **MCP**: resource-level `/mcp/s/<slug>`, aggregate-level `/mcp/g/<slug>` and the built-in `subdeck` endpoint. Tokens are bound to endpoints, with tool toggles and rate limits.
- **AI assistant**: built into the web UI and compatible with OpenAI Chat Completions. Tools can fetch, probe and diagnose resources, aggregates, TVBox, rules, AI endpoints and logs; write operations are proposals until approved. It does not use the MCP transport; it only shares the MCP tool registry and executor.
- **Observability**: traffic statistics, AI usage, access logs, audit logs and notification records. Notifications support generic webhooks (standard JSON, Feishu text or custom templates) and email (SMTP), covering 20 event types.
- **Monitoring**: host management with a one-command Go collector (`hk_` token, public report endpoint, expiry/tags, artifact download with SHA-256, optional signed auto-upgrade), plus service availability monitoring over HTTP/TCP/Ping with heartbeats, 24h/30d availability, certificates, notifications and an optional public status page.
- **Plugins**: L1 restricted-transform plugins expose one pure data-transform hook for public rule aggregate output (`rules.output.transform`). Administrators can install, bind, enable/disable, dry-run and uninstall single-file JSON packages (manifest + `index.mjs`) from Settings → Plugins; execution runs in isolated Node permission-model child processes with fail-open output and automatic disable after consecutive failures, plus a bundled official example. See [`docs/plugins.md`](docs/plugins.md) (Chinese). L2 host plugins provide Extensions → Plugin manager (`/plugins`) and a controlled plugin host: preview and install from public GitHub/Gitee repositories or uploaded zip/tar packages, run each plugin in its own persistent Node permission-model child process, expose `host.v1.*` capabilities according to manifest permissions, encrypt config secrets, embed plugin pages in a sandboxed iframe with short-lived tokens, and support lifecycle/config/update/rollback/uninstall and logs. No plugin marketplace, no runtime `npm install` (dependencies are installed once with a controlled `npm ci` only during install/upgrade), no multi-tenant support and no strong sandbox; see [`docs/plugin-host.md`](docs/plugin-host.md) (Chinese).
- **Health checks**: network-level checks for book sources, proxy subscriptions and TVBox/live sources. Results never store full URLs or sensitive headers.

## Quick start

### Docker (recommended)

Pull the published image from Docker Hub (`z499738316/subdeck`):

```bash
docker run -d --name subdeck \
  -p 8787:8787 \
  -v "$PWD/data:/data" \
  -v "$PWD/substore-data:/data/substore" \
  z499738316/subdeck:latest
```

The published image supports `linux/amd64` and `linux/arm64`.

Open `http://127.0.0.1:8787/`. There is no default password: the first visit shows a setup page where you create the administrator account and password. The data directory is `/data` inside the container: `data/` holds `subdeck.db`, the embedded subscription engine data and VictoriaMetrics data, plus `secret.key` only when it has been provisioned or restored (`secret.key` is never generated automatically for an empty database; see [docs/en/deployment.md](docs/en/deployment.md)); `substore-data/` is the optional host mount for the subscription engine.

`ADMIN_PASSWORD` is optional. When set, it synchronizes the administrator password on every container start and is therefore visible to anyone who can run `docker inspect`. Remove it after the initial setup or password recovery. The image embeds VictoriaMetrics (loopback only, `127.0.0.1:8428`); set `VM_ENABLED=0` to disable it.

### Local development

Node.js **26.13 or newer** is required (`engines` in `package.json` uses `>=26.13.0`, because the app uses the built-in `node:sqlite`).

```bash
npm ci
npm run build:web       # frontend bundle into public/
npm run build:backend   # tsc -> dist (production entry)
DATA_DIR=/tmp/subdeck-data ADMIN_PASSWORD='<strong-password>' npm start

# backend dev mode (builds backend first, then runs dist; no source-only run)
DATA_DIR=/tmp/subdeck-data npm run dev
# frontend dev server
npm run dev:web
```

3.0 refuses to run with the repository `data/` directory. Always point `DATA_DIR` at a directory outside the repository, for example `/tmp/subdeck-data`; the container uses the mounted `/data`. Production runs the compiled `dist/server.js` (`npm run dev` builds first and also runs `dist/`); the runtime image contains only build output (`dist/` plus `public/`), production `node_modules` and runtime assets, not source code. The default entry point is Fastify, and there is no legacy HTTP fallback.

A 2.10.2 database must be migrated before the first 3.0+ start; see [`docs/en/deployment.md`](docs/en/deployment.md) and the Chinese source document [`docs/migrations/3.0-upgrade.md`](docs/migrations/3.0-upgrade.md).

## Environment

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `8787` | HTTP port for the admin UI, API and public endpoints. |
| `HOST` | `0.0.0.0` | Listen address. |
| `DATA_DIR` | repository `./data` (rejected at runtime in 3.0) | Data root for the database, `secret.key`, subscription engine data and VictoriaMetrics data. Must be outside the repository for local runs; `/data` in the container. |
| `ADMIN_PASSWORD` | empty | When set, synchronizes the administrator password on every start. Visible through `docker inspect`; remove after setup or recovery. |
| `PROXY_SOCKET` | empty | Unix socket reserved for a reverse proxy. Only connections on this socket trust `X-Forwarded-For`. |
| `TRUST_PROXY` | empty | Comma-separated trusted proxy IPs/CIDRs/hostnames used to resolve the real client IP. `X-Forwarded-For` is not trusted by default. |
| `PROXY_SECRET` | empty | Shared secret for reverse proxies. Requests are trusted only when `X-Subdeck-Proxy-Token` matches. |
| `VM_ENABLED` | `1` | Docker only: start the embedded VictoriaMetrics instance. `0` disables it and returns to single-process behavior. |
| `VM_RETENTION_PERIOD` | `90d` | Docker only: VictoriaMetrics retention period. |
| `VM_MEMORY_LIMIT` | `256MB` | Docker only: VictoriaMetrics cache budget (not a container memory limit). |
| `VM_LATENCY_OFFSET` | `10s` | Docker only: metrics visibility delay (1-300 seconds, integer plus `s`/`m`/`h`; invalid values fall back to `10s`). |
| `VM_URL` | `http://127.0.0.1:8428` (Docker only) | Metrics write/query address. Accepts only `http` plus a loopback host; any other value disables the integration. |
| `VM_QUEUE_MAX` | `2000` | Bounded asynchronous metrics queue length (rows). |

The full list, including subscription engine and AI thinking options, is in [`docs/usage.md`](docs/usage.md).

## Public endpoints

Only enabled aggregates are reachable; resources are not published directly. Access tokens can be supplied as `?token=`, `X-Access-Token`, or for the AI gateway as `x-api-key`/`Authorization: Bearer`.

| Type | Paths |
| --- | --- |
| Aggregates | `/rules/proxy/<slug>`, `.sing-box.json`, `.adguard.txt`; `/rules/replacerule/<slug>`; `/rules/tocrule/<slug>`; `/tvbox/<slug>`; `/booksource/<slug>`; `/sub/<slug>` (`?target=<format>`); `/profile/<slug>`; `/opml/<file-slug>`; `/raw/<file-slug>` |
| Aggregate providers | `/profile/<slug>/rule/<key>`; `/tvbox/<slug>/source/<key>.json` |
| AI gateway | `/ai/<slug>`; `/ai/<slug>/v1/models`; `/ai/<slug>/v1/messages`; `/ai/<slug>/v1/chat/completions`; `/ai/<slug>/v1/responses` |
| MCP | `/mcp`; `/mcp/s/<slug>`; `/mcp/g/<slug>` |
| Monitoring | `POST /api/v1/host/report`; `/api/v1/host/agent/<version>/{install.sh,SHA256SUMS,linux-amd64,linux-arm64}`; `/install/<id>` (one-time install short link, 30 minutes and single use); `/status/<slug>` |
| Health | `/health` returns `{"status":"ok","version":"..."}` |

Monitoring endpoints, collector artifacts, one-time install links and status pages are served from the site root only. Resource-level legacy paths return `404`. Since 4.1, public aggregates only keep suffix-less paths; legacy suffixes and `/deck`, `/cc`, `/i`, `/status-page`, `/api/host/*` return `404` with no redirects. Public links are not guaranteed to be permanent; incompatible changes are listed with old and new values in task artifacts.

## Documentation

| Document | Content |
| --- | --- |
| [`docs/en/deployment.md`](docs/en/deployment.md) | Docker, Compose, reverse proxy, backup, 2.10.2 to 3.0 upgrade, rollback, multi-architecture builds, signing and OCI metadata |
| [`docs/en/security.md`](docs/en/security.md) | Threat model, transport, cookies, CSRF, security headers, rate limits, public endpoint exposure, SSRF boundaries, disclosure |
| [`docs/i18n-policy.md`](docs/i18n-policy.md) | Chinese-first language policy, English minimal set boundary and non-goals (Chinese) |
| [`docs/usage.md`](docs/usage.md) | Full usage guide (Chinese; source of truth): deployment, resources, aggregates, MCP, AI gateway, plugins, monitoring, reverse proxy, backup and security advice |
| [`docs/architecture.md`](docs/architecture.md) | Runtime architecture, ports, data flow, repository map and public endpoint summary (Chinese; source of truth) |
| [`docs/plugins.md`](docs/plugins.md) | L1 restricted-transform plugins: manifest/package, hook input/output, isolation, failure semantics, official example and security boundaries (Chinese) |
| [`docs/plugin-host.md`](docs/plugin-host.md) | L2 plugin host and plugin management: manifest/packages, host.v1 API, isolation/limits, outbound policy, iframe/tokens, data/logs/snapshots/backups, upgrade/rollback, audit and boundaries (Chinese) |
| [`CONTRIBUTING.md`](CONTRIBUTING.md) | Contribution process |
| [`SECURITY.md`](SECURITY.md) | Security policy and vulnerability disclosure |
| [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md) | Community code of conduct |
| [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) | Third-party components, versions and license texts |
| [`LICENSE`](LICENSE) | GNU Affero General Public License v3.0 only |

## License

Code created by the Subdeck project is licensed under the **GNU Affero General Public License v3.0 only (AGPL-3.0-only)**. See [`LICENSE`](LICENSE).

Copyright (C) 2026 godofwar.

- You may use, modify and distribute the project, but redistributed modified versions must keep the same license and provide the complete corresponding source.
- If a modified version is offered as a network service, section 13 of AGPL-3.0 requires providing the corresponding source to those users.
- The project is provided "as is", without any express or implied warranty.
- Closed-source commercial use, or any other use incompatible with AGPL-3.0, requires a separate license from the project authors. Contributions are accepted under the project CLA (see [`CLA.md`](CLA.md)), which is the precondition for this dual-licensing model.

### Third-party components

The subscription conversion core comes from Sub-Store (AGPL-3.0) and is distributed as an unmodified official backend bundle inside the image. This repository does not contain the Sub-Store frontend. Exact version, bundle hash, license text and corresponding source are listed in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).

Sub-Store copyright remains with its upstream authors and its own license continues to apply. The AGPL-3.0-only license of this project does not change the licensing or attribution of that third-party component.
