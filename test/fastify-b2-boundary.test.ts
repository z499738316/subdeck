import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  assertLockfileDependencies,
  assertRuntimeDependencyGovernance,
} from './helpers/runtime-deps.ts';
import { dirTs, dirTopTs } from './helpers/structure-baseline.ts';

/*
 * B2-AC-08 / B3a-AC-09 / B7：边界不变量。
 * B7 起旧 HTTP/旧 DB 已删除：断言文件不存在、server.ts 只有 Fastify 默认入口、
 * 业务代码不 import 平台层、auth_sessions 仅允许会话存储模块读写、依赖治理不变。
 */
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// B7：旧 HTTP/旧 DB 路径必须全部不存在（删除项，不得回流）。
const REMOVED_PATHS = [
  'src/db.js',
  'src/db',
  'src/http/routes',
  'src/http/router.js',
  'src/http/server.js',
  'src/http/response.js',
  'src/http/middleware',
  'src/app.js',
  'src/composition/app.js',
  'src/entry/legacy-entry.js',
  'src/infra/lifecycle.js',
  'src/infra/shutdown.js',
  'src/infra/background-tasks.js',
];

function walkFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isSymbolicLink()) return [];
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walkFiles(full) : [full];
  });
}

function runtimeSourceFiles() {
  // src/entry 是 3.0 进程入口，允许 initDb/buildApp；业务代码不得 import 平台层。
  const files = [
    ...walkFiles(path.join(REPO_ROOT, 'src', 'http')),
    ...walkFiles(path.join(REPO_ROOT, 'src', 'modules')),
    ...walkFiles(path.join(REPO_ROOT, 'src', 'infra')),
    ...walkFiles(path.join(REPO_ROOT, 'src', 'composition')),
    ...walkFiles(path.join(REPO_ROOT, 'src', 'entry')),
    ...walkFiles(path.join(REPO_ROOT, 'src')).filter(
      (file) => path.dirname(file) === path.join(REPO_ROOT, 'src') && /\.(js|ts)$/.test(file),
    ),
  ];
  // 全量 TS 迁移期：.ts 必须与 .js 一样被扫描，避免 rename 后静默漏扫（批次 4a）。
  return files.filter((file) => /\.(js|mjs|ts)$/.test(file));
}

// 批次 7f：infra 11 + composition 8 + entry 1 必须仍在本测试的扫描集合内。
const MIGRATED_INFRA_COMPOSITION_ENTRY_TS = [
  'src/infra/access-log-detail.ts',
  'src/infra/banners.ts',
  'src/infra/client-ip.ts',
  'src/infra/config.ts',
  'src/infra/errors.ts',
  'src/infra/logger.ts',
  'src/infra/outbound-http.ts',
  'src/infra/passwords.ts',
  'src/infra/proxy-socket.ts',
  'src/infra/public-url.ts',
  'src/infra/substore-embedded.ts',
  'src/composition/b3a-services.ts',
  'src/composition/b3b-services.ts',
  'src/composition/b3c-services.ts',
  'src/composition/b4-services.ts',
  'src/composition/b5a-services.ts',
  'src/composition/b5b-services.ts',
  'src/composition/fastify-app.ts',
  'src/composition/runtime-services.ts',
  'src/composition/plugin-host-notify.ts',
  'src/entry/fastify-entry.ts',
];

// 批次 4a：auth 10 + settings 9 + audit-detail 6 必须仍在本测试的扫描集合内。
const MIGRATED_MODULE_TS = [
  'src/modules/auth/core/attempts.ts',
  'src/modules/auth/core/sessions.ts',
  'src/modules/auth/core/session-store.ts',
  'src/modules/auth/core/totp.ts',
  'src/modules/auth/core/two-factor.ts',
  'src/modules/auth/core/service.ts',
  'src/modules/auth/pat/format.ts',
  'src/modules/auth/pat/repository.ts',
  'src/modules/auth/pat/service.ts',
  'src/modules/auth/pat/policy.ts',
  'src/modules/settings/core/shared-deps.ts',
  'src/modules/settings/pricing-service.ts',
  'src/modules/settings/core/parse.ts',
  'src/modules/settings/core/read-service.ts',
  'src/modules/settings/core/service.ts',
  'src/modules/settings/core/constants.ts',
  'src/modules/settings/core/read-helpers.ts',
  'src/modules/settings/core/validate-update.ts',
  'src/modules/settings/update/update.ts',
  'src/modules/audit-detail/core/sanitize.ts',
  'src/modules/audit-detail/core/push.ts',
  'src/modules/audit-detail/core/detail-builder.ts',
  'src/modules/audit-detail/core/settings-only.ts',
  'src/modules/audit-detail/core/settings.ts',
  'src/modules/audit-detail/core/constants.ts',
];
// 批次 4b：logs 13 + profile 14 必须仍在本测试的扫描集合内（52 个 modules .ts）。
const MIGRATED_LOGS_PROFILE_TS = [
  'src/modules/logs/audit-export.ts',
  'src/modules/logs/audit/insert.ts',
  'src/modules/logs/audit/service.ts',
  'src/modules/logs/queries/access-query.ts',
  'src/modules/logs/queries/audit-query.ts',
  'src/modules/logs/queries/filters.ts',
  'src/modules/logs/queries/service.ts',
  'src/modules/logs/traffic-stats/ai-aggregates.ts',
  'src/modules/logs/traffic-stats/ai-channels.ts',
  'src/modules/logs/traffic-stats/ai-queries.ts',
  'src/modules/logs/traffic-stats/service.ts',
  'src/modules/logs/traffic-stats/sql.ts',
  'src/modules/logs/traffic-stats/window.ts',
  'src/modules/profile/constants.ts',
  'src/modules/profile/content/core.ts',
  'src/modules/profile/content/format.ts',
  'src/modules/profile/content/groups.ts',
  'src/modules/profile/content/render.ts',
  'src/modules/profile/content/sources.ts',
  'src/modules/profile/interval.ts',
  'src/modules/profile/normalize/core.ts',
  'src/modules/profile/normalize/cycles.ts',
  'src/modules/profile/normalize/entries.ts',
  'src/modules/profile/normalize/groups.ts',
  'src/modules/profile/normalize/parse.ts',
  'src/modules/profile/normalize/settings.ts',
  'src/modules/profile/service.ts',
];
// 批次 4c：holidays 14 必须仍在本测试的扫描集合内（66 个 modules .ts）。
const MIGRATED_HOLIDAY_TS = [
  'src/modules/holidays/constants.ts',
  'src/modules/holidays/core/shared-deps.ts',
  'src/modules/holidays/core/service.ts',
  'src/modules/holidays/calendar.ts',
  'src/modules/holidays/calendar-service.ts',
  'src/modules/holidays/describe.ts',
  'src/modules/holidays/remote-config.ts',
  'src/modules/holidays/parse/index.ts',
  'src/modules/holidays/fetch/index.ts',
  'src/modules/holidays/fetch/state.ts',
  'src/modules/holidays/fetch/document.ts',
  'src/modules/holidays/window/index.ts',
  'src/modules/holidays/window/snapshot.ts',
  'src/modules/holidays/window/refresh.ts',
];
// 批次 5a：b4 20 必须仍在本测试的扫描集合内（86 个 modules .ts）。
const MIGRATED_B4_TS = [
  'src/modules/b4/agent/assets.ts',
  'src/modules/b4/common/crypto.ts',
  'src/modules/b4/common/errors.ts',
  'src/modules/b4/common/settings.ts',
  'src/modules/b4/hosts/series.ts',
  'src/modules/b4/hosts/service.ts',
  'src/modules/b4/hosts/store.ts',
  'src/modules/b4/hosts/token.ts',
  'src/modules/b4/install-links/store.ts',
  'src/modules/b4/maintenance/service.ts',
  'src/modules/b4/maintenance/store.ts',
  'src/modules/b4/metrics/service.ts',
  'src/modules/b4/monitors/service.ts',
  'src/modules/b4/monitors/store.ts',
  'src/modules/b4/monitors/targets.ts',
  'src/modules/b4/report/service.ts',
  'src/modules/b4/report/upgrade.ts',
  'src/modules/b4/status-events/service.ts',
  'src/modules/b4/status-events/store.ts',
  'src/modules/b4/status-page/service.ts',
  'src/modules/b4/status-page/store.ts',
];
// 批次 5b/5c/5d/5e/5f：b3b notifications 10 + subscriptions 6 + 顶层 8 + aggregates 54
// + resources 46（124 个 .ts）必须仍在本测试的扫描集合内。
const MIGRATED_B3B_TS = [
  'src/modules/b3b/notifications/channels.ts',
  'src/modules/b3b/notifications/delivery.ts',
  'src/modules/b3b/notifications/delivery/deliver.ts',
  'src/modules/b3b/notifications/delivery/errors.ts',
  'src/modules/b3b/notifications/delivery/request.ts',
  'src/modules/b3b/notifications/delivery/timing.ts',
  'src/modules/b3b/notifications/normalize/index.ts',
  'src/modules/b3b/notifications/normalize/readers.ts',
  'src/modules/b3b/notifications/repository.ts',
  'src/modules/b3b/notifications/service.ts',
  'src/modules/b3b/subscriptions/engine.ts',
  'src/modules/b3b/subscriptions/input.ts',
  'src/modules/b3b/subscriptions/links.ts',
  'src/modules/b3b/subscriptions/repository.ts',
  'src/modules/b3b/subscriptions/service.ts',
  'src/modules/b3b/subscriptions/views.ts',
  'src/modules/b3b/subscriptions/content-change.ts',
  'src/modules/b3b/crypto.ts',
  'src/modules/b3b/etag.ts',
  'src/modules/b3b/pagination.ts',
  'src/modules/b3b/service.ts',
  'src/modules/b3b/settings.ts',
  'src/modules/b3b/subscription-id.ts',
  'src/modules/b3b/substore-client.ts',
  'src/modules/b3b/text.ts',
  'src/modules/b3b/aggregates/access-keys/auth.ts',
  'src/modules/b3b/aggregates/access-keys/migrate.ts',
  'src/modules/b3b/aggregates/access-keys/model.ts',
  'src/modules/b3b/aggregates/access-keys/repository.ts',
  'src/modules/b3b/aggregates/access-keys/service.ts',
  'src/modules/b3b/aggregates/access-keys/support.ts',
  'src/modules/b3b/aggregates/bind.ts',
  'src/modules/b3b/aggregates/config-build/collection-core.ts',
  'src/modules/b3b/aggregates/config-build/file-content-core.ts',
  'src/modules/b3b/aggregates/config-build/generate-core.ts',
  'src/modules/b3b/aggregates/config-build/preview-core.ts',
  'src/modules/b3b/aggregates/config-build/rules-content-core.ts',
  'src/modules/b3b/aggregates/config-build/yaml.ts',
  'src/modules/b3b/aggregates/content.ts',
  'src/modules/b3b/aggregates/gateway.ts',
  'src/modules/b3b/aggregates/links.ts',
  'src/modules/b3b/aggregates/normalize.ts',
  'src/modules/b3b/aggregates/preview.ts',
  'src/modules/b3b/aggregates/repository-data.ts',
  'src/modules/b3b/aggregates/repository.ts',
  'src/modules/b3b/aggregates/service-mutations.ts',
  'src/modules/b3b/aggregates/service-profile.ts',
  'src/modules/b3b/aggregates/service.ts',
  'src/modules/b3b/aggregates/versions.ts',
  'src/modules/b3b/aggregates/views.ts',
  // 批次 5d：aggregates node-stats 12 + normalize 11 + stats 3 + tvbox-index 3。
  'src/modules/b3b/aggregates/node-stats/decision.ts',
  'src/modules/b3b/aggregates/node-stats/parse-singbox.ts',
  'src/modules/b3b/aggregates/node-stats/parse-yaml.ts',
  'src/modules/b3b/aggregates/node-stats/parser.ts',
  'src/modules/b3b/aggregates/node-stats/payload.ts',
  'src/modules/b3b/aggregates/node-stats/record.ts',
  'src/modules/b3b/aggregates/node-stats/regions.ts',
  'src/modules/b3b/aggregates/node-stats/repository.ts',
  'src/modules/b3b/aggregates/node-stats/sequence.ts',
  'src/modules/b3b/aggregates/node-stats/service.ts',
  'src/modules/b3b/aggregates/node-stats/summarize.ts',
  'src/modules/b3b/aggregates/node-stats/view.ts',
  'src/modules/b3b/aggregates/normalize/ai-weights.ts',
  'src/modules/b3b/aggregates/normalize/ai.ts',
  'src/modules/b3b/aggregates/normalize/book-source.ts',
  'src/modules/b3b/aggregates/normalize/common.ts',
  'src/modules/b3b/aggregates/normalize/constants.ts',
  'src/modules/b3b/aggregates/normalize/core.ts',
  'src/modules/b3b/aggregates/normalize/file.ts',
  'src/modules/b3b/aggregates/normalize/profile.ts',
  'src/modules/b3b/aggregates/normalize/rules.ts',
  'src/modules/b3b/aggregates/normalize/substore.ts',
  'src/modules/b3b/aggregates/normalize/tvbox.ts',
  'src/modules/b3b/aggregates/stats/formats.ts',
  'src/modules/b3b/aggregates/stats/rows.ts',
  'src/modules/b3b/aggregates/stats/stats.ts',
  'src/modules/b3b/aggregates/tvbox-index/build.ts',
  'src/modules/b3b/aggregates/tvbox-index/entries.ts',
  'src/modules/b3b/aggregates/tvbox-index/resources.ts',
  // 批次 5e：resources 顶层 23 个 .ts。
  'src/modules/b3b/resources/ai.ts',
  'src/modules/b3b/resources/availability.ts',
  'src/modules/b3b/resources/constants.ts',
  'src/modules/b3b/resources/content.ts',
  'src/modules/b3b/resources/context.ts',
  'src/modules/b3b/resources/import-preview.ts',
  'src/modules/b3b/resources/import.ts',
  'src/modules/b3b/resources/intervals.ts',
  'src/modules/b3b/resources/key-change.ts',
  'src/modules/b3b/resources/kind-info.ts',
  'src/modules/b3b/resources/live-parse.ts',
  'src/modules/b3b/resources/normalize.ts',
  'src/modules/b3b/resources/operations.ts',
  'src/modules/b3b/resources/repository.ts',
  'src/modules/b3b/resources/service.ts',
  'src/modules/b3b/resources/tvbox.ts',
  'src/modules/b3b/resources/validation-message-rules.ts',
  'src/modules/b3b/resources/validation-message.ts',
  'src/modules/b3b/resources/validation.ts',
  'src/modules/b3b/resources/version-diff.ts',
  'src/modules/b3b/resources/versions-service.ts',
  'src/modules/b3b/resources/versions.ts',
  'src/modules/b3b/resources/view.ts',
  'src/modules/b3b/resources/window.ts',
  'src/modules/b3b/resources/write.ts',
  // 批次 5f：resources 子目录 23 个 .ts（b3b 124/124）。
  'src/modules/b3b/resources/ai-config/common.ts',
  'src/modules/b3b/resources/ai-config/endpoint-fields.ts',
  'src/modules/b3b/resources/ai-config/endpoints.ts',
  'src/modules/b3b/resources/ai-config/model-config.ts',
  'src/modules/b3b/resources/ai-config/model-endpoints.ts',
  'src/modules/b3b/resources/ai-config/model-fields.ts',
  'src/modules/b3b/resources/ai-config/models.ts',
  'src/modules/b3b/resources/ai-config/pricing-number.ts',
  'src/modules/b3b/resources/ai-config/pricing.ts',
  'src/modules/b3b/resources/ai-config/tts-config.ts',
  'src/modules/b3b/resources/ai-config/type-config-specs.ts',
  'src/modules/b3b/resources/normalize/ai-model.ts',
  'src/modules/b3b/resources/normalize/checks.ts',
  'src/modules/b3b/resources/normalize/documents.ts',
  'src/modules/b3b/resources/normalize/fields.ts',
  'src/modules/b3b/resources/normalize/index.ts',
  'src/modules/b3b/resources/normalize/tvbox.ts',
  'src/modules/b3b/resources/versions/diff.ts',
  'src/modules/b3b/resources/versions/payload.ts',
  'src/modules/b3b/resources/versions/redact.ts',
  'src/modules/b3b/resources/versions/restore.ts',
  'src/modules/b3b/resources/versions/shared.ts',
  'src/modules/b3b/resources/versions/summary.ts',
];
// 批次 5g/5h：b3c 递归 51/51 全部 .ts 必须仍在本测试的扫描集合内（b3c 收口）。
const MIGRATED_B3C_TS = [
  'src/modules/b3c/book-source/challenge.ts',
  'src/modules/b3c/book-source/constants.ts',
  'src/modules/b3c/book-source/execute.ts',
  'src/modules/b3c/book-source/export.ts',
  'src/modules/b3c/book-source/fetch.ts',
  'src/modules/b3c/book-source/health-filter.ts',
  'src/modules/b3c/book-source/notify.ts',
  'src/modules/b3c/book-source/outcome.ts',
  'src/modules/b3c/book-source/probe.ts',
  'src/modules/b3c/book-source/rows.ts',
  'src/modules/b3c/book-source/run.ts',
  'src/modules/b3c/book-source/service.ts',
  'src/modules/b3c/book-source/single.ts',
  'src/modules/b3c/book-source/universe.ts',
  'src/modules/b3c/book-source/views.ts',
  'src/modules/b3c/subscription/directory.ts',
  'src/modules/b3c/subscription/helpers.ts',
  'src/modules/b3c/subscription/item.ts',
  'src/modules/b3c/subscription/notify.ts',
  'src/modules/b3c/subscription/probe.ts',
  'src/modules/b3c/subscription/rows.ts',
  'src/modules/b3c/subscription/run.ts',
  'src/modules/b3c/subscription/service.ts',
  'src/modules/b3c/subscription/views.ts',
  'src/modules/b3c/ai/models.ts',
  'src/modules/b3c/ai/service.ts',
  'src/modules/b3c/ai/usage-export.ts',
  'src/modules/b3c/ai/usage.ts',
  'src/modules/b3c/check-run-view.ts',
  'src/modules/b3c/check-runs/service.ts',
  'src/modules/b3c/hash.ts',
  'src/modules/b3c/ids.ts',
  'src/modules/b3c/repository.ts',
  'src/modules/b3c/safe-url.ts',
  'src/modules/b3c/settings.ts',
  'src/modules/b3c/tvbox/channel-sample.ts',
  'src/modules/b3c/tvbox/constants.ts',
  'src/modules/b3c/tvbox/execute.ts',
  'src/modules/b3c/tvbox/fetch-domain.ts',
  'src/modules/b3c/tvbox/fetch.ts',
  'src/modules/b3c/tvbox/judge.ts',
  'src/modules/b3c/tvbox/live-parse.ts',
  'src/modules/b3c/tvbox/notify.ts',
  'src/modules/b3c/tvbox/outcome.ts',
  'src/modules/b3c/tvbox/preview.ts',
  'src/modules/b3c/tvbox/probe.ts',
  'src/modules/b3c/tvbox/rows.ts',
  'src/modules/b3c/tvbox/run.ts',
  'src/modules/b3c/tvbox/service.ts',
  'src/modules/b3c/tvbox/summary.ts',
  'src/modules/b3c/tvbox/targets.ts',
  'src/modules/b3c/tvbox/universe.ts',
];
// 批次 6a：b5a 递归 10/10 全部 .ts 必须仍在本测试的扫描集合内（b5a 收口）。
const MIGRATED_B5A_TS = [
  'src/modules/b5a/ai-chat/service.ts',
  'src/modules/b5a/ai-chat/tool-data.ts',
  'src/modules/b5a/gateway/access-log.ts',
  'src/modules/b5a/gateway/body.ts',
  'src/modules/b5a/gateway/dispatch-errors.ts',
  'src/modules/b5a/gateway/dispatch-routes.ts',
  'src/modules/b5a/gateway/dispatch.ts',
  'src/modules/b5a/gateway/plugin.ts',
  'src/modules/b5a/gateway/quota.ts',
  'src/modules/b5a/gateway/runtime.ts',
];
// 批次 6c：b5b/mcp 递归 47/47 全部 .ts 必须仍在本测试的扫描集合内（b5b 收口）。
const MIGRATED_B5B_TS = [
  'src/modules/b5b/mcp/admin-service.ts',
  'src/modules/b5b/mcp/aggregation-service.ts',
  'src/modules/b5b/mcp/builtin-config.ts',
  'src/modules/b5b/mcp/builtin-view.ts',
  'src/modules/b5b/mcp/cache.ts',
  'src/modules/b5b/mcp/check-service.ts',
  'src/modules/b5b/mcp/config.ts',
  'src/modules/b5b/mcp/constants.ts',
  'src/modules/b5b/mcp/crypto.ts',
  'src/modules/b5b/mcp/export-service.ts',
  'src/modules/b5b/mcp/normalize-server.ts',
  'src/modules/b5b/mcp/normalize-validation.ts',
  'src/modules/b5b/mcp/normalize.ts',
  'src/modules/b5b/mcp/profiles.ts',
  'src/modules/b5b/mcp/repository.ts',
  'src/modules/b5b/mcp/resource-service.ts',
  'src/modules/b5b/mcp/serialize.ts',
  'src/modules/b5b/mcp/slug.ts',
  'src/modules/b5b/mcp/test-call-service.ts',
  'src/modules/b5b/mcp/text.ts',
  'src/modules/b5b/mcp/token-scope.ts',
  'src/modules/b5b/mcp/token-service.ts',
  'src/modules/b5b/mcp/tools-service.ts',
  'src/modules/b5b/mcp/gateway/audit.ts',
  'src/modules/b5b/mcp/gateway/handler.ts',
  'src/modules/b5b/mcp/gateway/headers.ts',
  'src/modules/b5b/mcp/gateway/index.ts',
  'src/modules/b5b/mcp/gateway/messages.ts',
  'src/modules/b5b/mcp/gateway/paths.ts',
  'src/modules/b5b/mcp/gateway/plugin.ts',
  'src/modules/b5b/mcp/gateway/rpc.ts',
  'src/modules/b5b/mcp/gateway/state-rate-limit.ts',
  'src/modules/b5b/mcp/gateway/state-streams.ts',
  'src/modules/b5b/mcp/gateway/state.ts',
  'src/modules/b5b/mcp/gateway/tools-call.ts',
  'src/modules/b5b/mcp/gateway/tools-list.ts',
  'src/modules/b5b/mcp/gateway/builtin-runner.ts',
  'src/modules/b5b/mcp/gateway/sse-control.ts',
  'src/modules/b5b/mcp/upstream/api.ts',
  'src/modules/b5b/mcp/upstream/constants.ts',
  'src/modules/b5b/mcp/upstream/index.ts',
  'src/modules/b5b/mcp/upstream/messages.ts',
  'src/modules/b5b/mcp/upstream/session-http.ts',
  'src/modules/b5b/mcp/upstream/session-sse-stream.ts',
  'src/modules/b5b/mcp/upstream/session-sse.ts',
  'src/modules/b5b/mcp/upstream/session-stdio.ts',
  'src/modules/b5b/mcp/upstream/session-ws.ts',
  'src/modules/b5b/mcp/upstream/tools.ts',
  'src/modules/b5b/mcp/upstream/upstream-http.ts',
];
// 批次 6e：b6a 递归 22/22 全部 .ts 必须仍在本测试的扫描集合内（顶层 15 + public 7）。
const MIGRATED_B6A_TS = [
  'src/modules/b6a/access-log.ts',
  'src/modules/b6a/cert-notices.ts',
  'src/modules/b6a/expiry-notices.ts',
  'src/modules/b6a/host-alert-dispatch.ts',
  'src/modules/b6a/host-alert-format.ts',
  'src/modules/b6a/host-alerts.ts',
  'src/modules/b6a/host-offline-alerts.ts',
  'src/modules/b6a/lifecycle.ts',
  'src/modules/b6a/maintenance-notify.ts',
  'src/modules/b6a/monitor-notify.ts',
  'src/modules/b6a/notifications.ts',
  'src/modules/b6a/notify-delivery-queue.ts',
  'src/modules/b6a/resource-changed.ts',
  'src/modules/b6a/tasks-monitor.ts',
  'src/modules/b6a/tasks-support.ts',
  'src/modules/b6a/tasks.ts',
  'src/modules/b6a/tasks-status-events.ts',
  'src/modules/b6a/public/access.ts',
  'src/modules/b6a/public/cache.ts',
  'src/modules/b6a/public/content.ts',
  'src/modules/b6a/public/plugin.ts',
  'src/modules/b6a/public/source.ts',
  'src/modules/b6a/public/tvbox-builder.ts',
  'src/modules/b6a/mcp-patrol.ts',
  'src/modules/b6a/public/util.ts',
];
// 批次 10b + 10c：ai-gateway 62 个 .js 全部 → .ts（收口）。
const MIGRATED_AI_GATEWAY_TS = [
  'src/modules/ai-gateway/abort-tracker.ts',
  'src/modules/ai-gateway/b3c-admin/service.ts',
  'src/modules/ai-gateway/constants.ts',
  'src/modules/ai-gateway/core.ts',
  'src/modules/ai-gateway/errors.ts',
  'src/modules/ai-gateway/handlers/chat.ts',
  'src/modules/ai-gateway/handlers/count-tokens.ts',
  'src/modules/ai-gateway/handlers/images.ts',
  'src/modules/ai-gateway/handlers/messages.ts',
  'src/modules/ai-gateway/handlers/responses.ts',
  'src/modules/ai-gateway/handlers/speech.ts',
  'src/modules/ai-gateway/handlers/transcription.ts',
  'src/modules/ai-gateway/handlers/video.ts',
  'src/modules/ai-gateway/http.ts',
  'src/modules/ai-gateway/internal/candidates-common.ts',
  'src/modules/ai-gateway/internal/error-payload.ts',
  'src/modules/ai-gateway/internal/http-primitives.ts',
  'src/modules/ai-gateway/internal/nonchat-candidates.ts',
  'src/modules/ai-gateway/internal/test-probes.ts',
  'src/modules/ai-gateway/internal/upstream-fetch.ts',
  'src/modules/ai-gateway/models-view.ts',
  'src/modules/ai-gateway/protocol/metrics.ts',
  'src/modules/ai-gateway/protocol/report-once.ts',
  'src/modules/ai-gateway/protocol/thinking.ts',
  'src/modules/ai-gateway/protocol/validate.ts',
  'src/modules/ai-gateway/providers/audio-duration.ts',
  'src/modules/ai-gateway/providers/nonchat-io.ts',
  'src/modules/ai-gateway/providers/tts/build-request.ts',
  'src/modules/ai-gateway/providers/tts/collect-stream.ts',
  'src/modules/ai-gateway/providers/tts/collect-volc.ts',
  'src/modules/ai-gateway/providers/tts/collect.ts',
  'src/modules/ai-gateway/providers/tts/config.ts',
  'src/modules/ai-gateway/providers/tts/index.ts',
  'src/modules/ai-gateway/providers/tts/request.ts',
  'src/modules/ai-gateway/providers/video-signing.ts',
  'src/modules/ai-gateway/public/usage-context-core.ts',
  'src/modules/ai-gateway/routing/candidates.ts',
  'src/modules/ai-gateway/routing/failover.ts',
  'src/modules/ai-gateway/routing/nonchat-attempt.ts',
  'src/modules/ai-gateway/routing/nonchat.ts',
  'src/modules/ai-gateway/routing/target-candidates.ts',
  'src/modules/ai-gateway/sampling/collector.ts',
  'src/modules/ai-gateway/sampling/config.ts',
  'src/modules/ai-gateway/sampling/record.ts',
  'src/modules/ai-gateway/sampling/retention.ts',
  'src/modules/ai-gateway/sampling/service.ts',
  'src/modules/ai-gateway/sampling/store.ts',
  'src/modules/ai-gateway/sanitize.ts',
  'src/modules/ai-gateway/state.ts',
  'src/modules/ai-gateway/stream/anthropic.ts',
  'src/modules/ai-gateway/stream/backpressure.ts',
  'src/modules/ai-gateway/stream/common.ts',
  'src/modules/ai-gateway/stream/nonstream.ts',
  'src/modules/ai-gateway/stream/openai.ts',
  'src/modules/ai-gateway/stream/responses.ts',
  'src/modules/ai-gateway/test-constants.ts',
  'src/modules/ai-gateway/test-upstream.ts',
  'src/modules/ai-gateway/test/service.ts',
  'src/modules/ai-gateway/usage/budget-core.ts',
  'src/modules/ai-gateway/usage/budget-factory.ts',
  'src/modules/ai-gateway/usage/counters-factory.ts',
  'src/modules/ai-gateway/usage/estimate.ts',
];
// 批次 10d/10e：ai-assistant 8 + ai-tools 42 个 .js 全部同路径迁 .ts（两目录收口）。
const MIGRATED_AI_TOOLS_TS = [
  'src/modules/ai-assistant/budgets.ts',
  'src/modules/ai-assistant/chat-client.ts',
  'src/modules/ai-assistant/chat.ts',
  'src/modules/ai-assistant/core.ts',
  'src/modules/ai-assistant/legacy.ts',
  'src/modules/ai-assistant/prompt.ts',
  'src/modules/ai-assistant/result.ts',
  'src/modules/ai-assistant/test-service.ts',
  'src/modules/ai-tools/aggregate-format.ts',
  'src/modules/ai-tools/constants.ts',
  'src/modules/ai-tools/core.ts',
  'src/modules/ai-tools/data.ts',
  'src/modules/ai-tools/definitions/admin.ts',
  'src/modules/ai-tools/definitions/ai.ts',
  'src/modules/ai-tools/definitions/check.ts',
  'src/modules/ai-tools/definitions/content.ts',
  'src/modules/ai-tools/definitions/index.ts',
  'src/modules/ai-tools/definitions/resource.ts',
  'src/modules/ai-tools/definitions/shared.ts',
  'src/modules/ai-tools/definitions/subscription.ts',
  'src/modules/ai-tools/definitions/system.ts',
  'src/modules/ai-tools/domain-packs.ts',
  'src/modules/ai-tools/executor.ts',
  'src/modules/ai-tools/io.ts',
  'src/modules/ai-tools/labels.ts',
  'src/modules/ai-tools/read-limited.ts',
  'src/modules/ai-tools/registry.ts',
  'src/modules/ai-tools/resource-normalize.ts',
  'src/modules/ai-tools/tools/admin-tvbox.ts',
  'src/modules/ai-tools/tools/admin.ts',
  'src/modules/ai-tools/tools/ai.ts',
  'src/modules/ai-tools/tools/check.ts',
  'src/modules/ai-tools/tools/check/inspect-tvbox.ts',
  'src/modules/ai-tools/tools/check/legado-book-source.ts',
  'src/modules/ai-tools/tools/check/legado-search.ts',
  'src/modules/ai-tools/tools/check/legado-stages.ts',
  'src/modules/ai-tools/tools/check/legado-state.ts',
  'src/modules/ai-tools/tools/check/tvbox-site.ts',
  'src/modules/ai-tools/tools/check/validate-resource.ts',
  'src/modules/ai-tools/tools/cms.ts',
  'src/modules/ai-tools/tools/content.ts',
  'src/modules/ai-tools/tools/domain.ts',
  'src/modules/ai-tools/tools/fetch.ts',
  'src/modules/ai-tools/tools/html.ts',
  'src/modules/ai-tools/tools/resource.ts',
  'src/modules/ai-tools/tools/rules-audit.ts',
  'src/modules/ai-tools/tools/shared.ts',
  'src/modules/ai-tools/tools/subscription.ts',
  'src/modules/ai-tools/tools/system.ts',
  'src/modules/ai-tools/tools/text.ts',
];
// 批次 10f：backup 18 个 .js 同路径迁 .ts（目录收口，0 个 .js）。
const MIGRATED_BACKUP_TS = [
  'src/modules/backup/constants.ts',
  'src/modules/backup/encryption.ts',
  'src/modules/backup/format.ts',
  'src/modules/backup/fs-ops.ts',
  'src/modules/backup/local-dir.ts',
  'src/modules/backup/notify.ts',
  'src/modules/backup/passphrase.ts',
  'src/modules/backup/pipeline.ts',
  'src/modules/backup/retention.ts',
  'src/modules/backup/run.ts',
  'src/modules/backup/schedule.ts',
  'src/modules/backup/service.ts',
  'src/modules/backup/state.ts',
  'src/modules/backup/tar.ts',
  'src/modules/backup/validate.ts',
  'src/modules/backup/webdav/client.ts',
  'src/modules/backup/webdav/transport.ts',
  'src/modules/backup/webdav/url.ts',
];
// 批次 10g：tvbox 17 + vm-metrics 9 个 .js 同路径迁 .ts（两目录收口，0 个 .js）。
const MIGRATED_TVBOX_TS = [
  'src/modules/tvbox/config/build.ts',
  'src/modules/tvbox/config/context.ts',
  'src/modules/tvbox/config/load.ts',
  'src/modules/tvbox/core/build.ts',
  'src/modules/tvbox/core/constants.ts',
  'src/modules/tvbox/core/fetch.ts',
  'src/modules/tvbox/core/index.ts',
  'src/modules/tvbox/core/json.ts',
  'src/modules/tvbox/core/shared-deps.ts',
  'src/modules/tvbox/core/validate.ts',
  'src/modules/tvbox/merge/sites.ts',
  'src/modules/tvbox/merge/top-level.ts',
  'src/modules/tvbox/normalize/multi-repo.ts',
  'src/modules/tvbox/normalize/spec.ts',
  'src/modules/tvbox/normalize/urls.ts',
  'src/modules/tvbox/normalize/warnings.ts',
  'src/modules/tvbox/service.ts',
];
const MIGRATED_VM_METRICS_TS = [
  'src/modules/vm-metrics/cache.ts',
  'src/modules/vm-metrics/client.ts',
  'src/modules/vm-metrics/config.ts',
  'src/modules/vm-metrics/handlers.ts',
  'src/modules/vm-metrics/prometheus.ts',
  'src/modules/vm-metrics/queries.ts',
  'src/modules/vm-metrics/query-range.ts',
  'src/modules/vm-metrics/service.ts',
  'src/modules/vm-metrics/writer.ts',
];
// 批次 10h：monitor-services 9 + legado 6 + notifications 5 + monitor-hosts 5 + rule-formats/proxy/mcp-server 各 1
// 同路径迁 .ts（7 目录收口，28/28）；目录递归 0 个 .js。
// 2026-12-22（4.30 体检批 2）：mcp-server 兜底常量随发版位点 6 → 5 删除，清单现为 27。
const MIGRATED_MONITOR_BATCH_TS = [
  'src/modules/monitor-services/assertions.ts',
  'src/modules/monitor-services/maintenance.ts',
  'src/modules/monitor-services/probe-http.ts',
  'src/modules/monitor-services/probe-ping.ts',
  'src/modules/monitor-services/probe-tcp.ts',
  'src/modules/monitor-services/public-status-page.ts',
  'src/modules/monitor-services/status-events.ts',
  'src/modules/monitor-services/target-guard.ts',
  'src/modules/monitor-services/validation.ts',
  'src/modules/legado/core/index.ts',
  'src/modules/legado/core/merge.ts',
  'src/modules/legado/core/shared-deps.ts',
  'src/modules/legado/parse/index.ts',
  'src/modules/legado/rules/index.ts',
  'src/modules/legado/rules/merge.ts',
  'src/modules/notifications/delivery/deliver.ts',
  'src/modules/notifications/delivery/errors.ts',
  'src/modules/notifications/delivery/request.ts',
  'src/modules/notifications/delivery/smtp.ts',
  'src/modules/notifications/delivery/timing.ts',
  'src/modules/monitor-hosts/install-command.ts',
  'src/modules/monitor-hosts/install-script.ts',
  'src/modules/monitor-hosts/offline-package.ts',
  'src/modules/monitor-hosts/rate-limiter.ts',
  'src/modules/monitor-hosts/validation.ts',
  'src/modules/rule-formats/service.ts',
  'src/modules/proxy/service.ts',
];
MIGRATED_MODULE_TS.push(
  ...MIGRATED_LOGS_PROFILE_TS,
  ...MIGRATED_HOLIDAY_TS,
  ...MIGRATED_B4_TS,
  ...MIGRATED_B3B_TS,
  ...MIGRATED_B3C_TS,
  ...MIGRATED_B5A_TS,
  ...MIGRATED_B5B_TS,
  ...MIGRATED_B6A_TS,
  ...MIGRATED_AI_GATEWAY_TS,
  ...MIGRATED_AI_TOOLS_TS,
  ...MIGRATED_BACKUP_TS,
  ...MIGRATED_TVBOX_TS,
  ...MIGRATED_VM_METRICS_TS,
  ...MIGRATED_MONITOR_BATCH_TS,
);

test('B7：旧入口/旧 HTTP/旧 DB 文件全部不存在；server.ts 只保留 Fastify 默认入口', () => {
  for (const rel of REMOVED_PATHS) {
    assert.equal(fs.existsSync(path.join(REPO_ROOT, rel)), false, `${rel} 必须不存在`);
  }
  const serverSource = fs.readFileSync(path.join(REPO_ROOT, 'server.ts'), 'utf8');
  assert.doesNotMatch(serverSource, /SUB_DECK_LEGACY_HTTP/);
  assert.doesNotMatch(serverSource, /legacy-entry/);
  assert.match(serverSource, /import\('\.\/src\/entry\/fastify-entry\.js'\)/);
  assert.doesNotMatch(serverSource, /^import .*src\/db\.js/m);
  assert.doesNotMatch(serverSource, /^import .*src\/composition\/app\.js/m);
  assert.doesNotMatch(serverSource, /^import .*src\/http\/server\.js/m);
});

test('业务代码不 import/引用平台层、schema_migrations；auth_sessions 仅限会话存储', () => {
  const forbidden = ['src/platform/', 'schema_migrations', 'auth_sessions'];
  const authSessionsAllowed = new Set(['src/modules/auth/core/session-store.ts']);
  const scanned = runtimeSourceFiles().map((file) =>
    path.relative(REPO_ROOT, file).split(path.sep).join('/'),
  );
  for (const rel of MIGRATED_MODULE_TS) {
    assert.ok(scanned.includes(rel), `${rel} 必须进入 B2 边界扫描集合（.ts walker 不得漏扫）`);
  }
  assert.equal(
    scanned.filter((rel) => MIGRATED_MODULE_TS.includes(rel)).length,
    533,
    '批次 4a/4b/4c/5a/5b/5c/5d/5e/5f/5g/5h/6a/6b/6c/6d/6e/10b/10c/10d/10e/10f/10g/10h 与 B 批 2/3、C2 新增、4.30 体检批 1 新增的 533 个 modules .ts 必须全部被扫描（mcp-server 兜底常量已于 2026-12-22 删除）',
  );
  assertHttpFamiliesScanned(scanned);
  for (const rel of MIGRATED_INFRA_COMPOSITION_ENTRY_TS) {
    assert.ok(scanned.includes(rel), `${rel} 必须进入 B2 边界扫描集合（.ts walker 不得漏扫）`);
  }
  assert.equal(
    scanned.filter((rel) => MIGRATED_INFRA_COMPOSITION_ENTRY_TS.includes(rel)).length,
    21,
    '批次 7f 的 21 个 infra/composition/entry .ts 必须全部被扫描',
  );
  for (const rel of scanned) {
    const file = path.join(REPO_ROOT, rel);
    const text = fs.readFileSync(file, 'utf8');
    for (const needle of forbidden) {
      if (needle === 'auth_sessions' && authSessionsAllowed.has(rel)) continue;
      assert.equal(text.includes(needle), false, `${rel} 引用了 ${needle}`);
    }
  }
  // 进程入口允许 initDb，但只能动态加载 fastify-entry（默认分支不加载旧层）。
  const entry = fs.readFileSync(path.join(REPO_ROOT, 'src/entry/fastify-entry.ts'), 'utf8');
  assert.match(entry, /from '\.\.\/platform\/db\.js'/);
  assert.doesNotMatch(entry, /from '\.\.\/db\.js'/);
  assert.doesNotMatch(entry, /from '\.\.\/http\/server\.js'/);
  assert.doesNotMatch(entry, /from '\.\.\/composition\/app\.js'/);
});

test('web 前端不引用服务端平台层；B2 不新增源码依赖', () => {
  for (const file of walkFiles(path.join(REPO_ROOT, 'web', 'src'))) {
    const text = fs.readFileSync(file, 'utf8');
    assert.equal(text.includes('src/platform'), false, `${file} 引用了 src/platform`);
    assert.equal(text.includes('schema_migrations'), false, `${file} 引用了 schema_migrations`);
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  const lock = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package-lock.json'), 'utf8'));
  assertRuntimeDependencyGovernance(pkg, 'package.json');
  assertLockfileDependencies(pkg, lock, 'package-lock.json');
  assert.match(pkg.version, /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/);
});

test('B2 只以新基线/CLI 替换 B0 探针，不残留旧入口', () => {
  assert.equal(fs.existsSync(path.join(REPO_ROOT, 'scripts', 'migrate-b0.mjs')), false);
  assert.equal(
    fs.existsSync(path.join(REPO_ROOT, 'src', 'platform', 'migrations', 'sql', '001_b0_probe.sql')),
    false,
  );
  const baseline = fs.readFileSync(
    path.join(REPO_ROOT, 'src', 'platform', 'migrations', 'sql', '001_baseline_3_0.sql'),
    'utf8',
  );
  assert.equal(baseline.includes('family_services'), true);
  assert.equal(/CREATE TABLE family_services/.test(baseline), false);
  for (const cli of [
    'db-migrate.ts',
    'db-backup.ts',
    'db-backup-verify.ts',
    'db-restore.ts',
    'migrate-2.10.2-to-3.0.ts',
  ]) {
    assert.equal(fs.existsSync(path.join(REPO_ROOT, 'scripts', cli)), true, cli);
  }
});

// contracts 50 + routes 42 + fastify 顶层 22 进入 src/http walker（批次 7a/7b/7c/7d/7e）。
function assertHttpFamiliesScanned(scanned: string[]) {
  const contractsTs = fs
    .readdirSync(path.join(REPO_ROOT, 'src/http/fastify/contracts'))
    .filter((name) => name.endsWith('.ts') && !name.startsWith('__probe'))
    .sort();
  assert.equal(
    contractsTs.length,
    dirTs('src/http/fastify/contracts'),
    'contracts 必须恰为 54 个 .ts（含 L2 5 个）',
  );
  for (const name of contractsTs) {
    const rel = `src/http/fastify/contracts/${name}`;
    assert.ok(scanned.includes(rel), `${rel} 必须进入 B2 边界扫描集合（.ts walker 不得漏扫）`);
  }
  const routesTs = fs
    .readdirSync(path.join(REPO_ROOT, 'src/http/fastify/routes'))
    .filter((name) => name.endsWith('.ts') && !name.startsWith('__probe'))
    .sort();
  assert.equal(
    routesTs.length,
    dirTs('src/http/fastify/routes'),
    'routes 必须恰为 46 个 .ts（含 L2 4 个 + 015 测速路由）',
  );
  for (const name of routesTs) {
    const rel = `src/http/fastify/routes/${name}`;
    assert.ok(scanned.includes(rel), `${rel} 必须进入 B2 边界扫描集合（.ts walker 不得漏扫）`);
  }
  const fastifyTopTs = fs
    .readdirSync(path.join(REPO_ROOT, 'src/http/fastify'), { withFileTypes: true })
    .filter(
      (entry) => entry.isFile() && entry.name.endsWith('.ts') && !entry.name.startsWith('__probe'),
    )
    .map((entry) => entry.name)
    .sort();
  assert.equal(
    fastifyTopTs.length,
    dirTopTs('src/http/fastify'),
    'fastify 顶层必须恰为 22 个 .ts（批次 7e 收口）',
  );
  for (const name of fastifyTopTs) {
    const rel = `src/http/fastify/${name}`;
    assert.ok(scanned.includes(rel), `${rel} 必须进入 B2 边界扫描集合（.ts walker 不得漏扫）`);
  }
}
