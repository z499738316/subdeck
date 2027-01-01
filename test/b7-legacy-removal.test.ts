// B7 守卫：旧层不得回流。
// - 旧 HTTP/旧装配/旧入口/旧门面/旧 DB 路径不存在；src 根 0 个 .js；
// - 所有相对 import 解析目标真实存在且不指向已删除路径（失败给文件+行号）；
// - 当前源码/脚本/文档/角色/skill 无旧入口/旧开关/旧符号；
// - 运行时依赖治理与 Docker healthcheck 不变；node:http 只允许合法文件。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  assertLockfileDependencies,
  assertRuntimeDependencyGovernance,
} from './helpers/runtime-deps.ts';
import { dirTs, dirTopTs } from './helpers/structure-baseline.ts';

const root = path.resolve(import.meta.dirname, '..');
const rel = (file: string) => path.relative(root, file).split(path.sep).join('/');

const REMOVED_FILES = [
  'src/app.js',
  'src/db.js',
  'src/db',
  'src/entry/legacy-entry.js',
  'src/composition/app.js',
  'src/infra/lifecycle.js',
  'src/infra/shutdown.js',
  'src/infra/background-tasks.js',
  'src/http/server.js',
  'src/http/router.js',
  'src/http/body.js',
  'src/http/response.js',
  'src/http/static.js',
  'src/http/public-base.js',
  'src/http/public-content.js',
  'src/http/route-params.js',
  'src/http/middleware',
  'src/http/routes',
  'src/modules/subscriptions/public-routes.js',
  'src/modules/subscriptions/public-content.js',
  'src/modules/subscriptions/public-rules.js',
  'src/modules/subscriptions/public-tvbox.js',
  'src/modules/subscriptions/public-booksource.js',
  'src/modules/subscriptions/public-providers.js',
  'src/modules/subscriptions/public-file.js',
  'src/modules/subscriptions/public-access.js',
  'src/modules/monitor-services/public-status-page-legacy.js',
  'src/modules/ai-tools/legacy-data.js',
  'src/modules/ai-tools/default-data.js',
  'test/helpers/route-registry.js',
  'test/helpers/s423-holiday-contract.js',
];

const OLD_ROOT_FACADES = [
  'aggregate-versions',
  'aggregates',
  'app',
  'audit-detail',
  'auth',
  'book-source-checks',
  'db',
  'errors',
  'holiday-fetch',
  'legado-rules',
  'legado',
  'logs',
  'mcp-gateway',
  'mcp-server',
  'mcp-tokens',
  'mcp-upstream',
  'mcp',
  'notifications',
  'profile',
  'resource-import',
  'resource-sync',
  'resources',
  'settings',
  'subscription-checks',
  'substore',
  'tvbox-aggregates',
  'tvbox-checks',
  'tvbox',
  'versions',
];

// 历史/报告/归档白名单：不得扩大。内部工具目录（隐藏目录，不随公开仓库发布）
// 下的流水线产物同样视为历史。
function internalToolsRoot() {
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory() || !entry.name.startsWith('.') || entry.name === '.git') continue;
    if (fs.existsSync(path.join(root, entry.name, 'agents'))) return entry.name;
  }
  return null;
}
const INTERNAL_ROOT = internalToolsRoot();
const HISTORICAL_DIRS = ['docs/archive/', ...(INTERNAL_ROOT ? [`${INTERNAL_ROOT}/pipeline/`] : [])];
// tech-debt.md 只登记当前债务：旧符号不得出现在该文件。
const CURRENT_DOCS = [
  'AGENTS.md',
  'README.md',
  'docs/README.md',
  'docs/architecture.md',
  'docs/coding-standards.md',
  'docs/usage.md',
  'docs/ai-workbench-mcp.md',
  'docs/plugins.md',
];
const CURRENT_ROLE_FILES = INTERNAL_ROOT
  ? [
      `${INTERNAL_ROOT}/agents/dev.md`,
      `${INTERNAL_ROOT}/agents/context/dev.md`,
      `${INTERNAL_ROOT}/agents/context/shared.md`,
      `${INTERNAL_ROOT}/agents/ai-gateway-judge.md`,
      `${INTERNAL_ROOT}/agents/ai-gateway-tester.md`,
      `${INTERNAL_ROOT}/agents/ai-gateway-fixer.md`,
      `${INTERNAL_ROOT}/skills/ai-gateway-audit/SKILL.md`,
    ]
  : [];
const FORBIDDEN_SYMBOLS =
  /SUB_DECK_LEGACY_HTTP|isLegacyEnabled|detectThreePointZeroDatabase|legacy-entry|legacy_entry|createRequestHandler|createApiHandler|createApiRoutes|startApplication|setupGracefulShutdown|startBackgroundTasks|\bsendJson\b|\bsendText\b|\bsendError\b/;

function walk(dir: string, out: string[] = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', '.git'].includes(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(m?js|ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

function sourceFiles() {
  return [
    path.join(root, 'server.ts'),
    ...walk(path.join(root, 'src')),
    ...walk(path.join(root, 'scripts')),
    ...walk(path.join(root, 'test')),
    ...walk(path.join(root, 'e2e')),
  ];
}

const SPEC_RE = /(?:from\s+|import\(\s*)['"](\.[^'"]+)['"]/g;

function resolveSpecifier(fromFile: string, spec: string) {
  const abs = path.resolve(path.dirname(fromFile), spec);
  // dist/ 是构建产物，公开导出树不包含；其存在性由 npm test 的 dist 契约用例校验。
  if (abs === path.join(root, 'dist') || abs.startsWith(`${path.join(root, 'dist')}${path.sep}`)) {
    return abs;
  }
  for (const candidate of [
    abs,
    `${abs}.js`,
    `${abs}.mjs`,
    `${abs}.ts`,
    `${abs}.tsx`,
    path.join(abs, 'index.js'),
    path.join(abs, 'index.ts'),
  ]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  // TS ESM 写法：源码里的 `./x.js` 指向磁盘上的 `./x.ts`。
  if (/\.(js|mjs|cjs)$/.test(abs)) {
    const stripped = abs.replace(/\.(js|mjs|cjs)$/, '');
    for (const ext of ['.ts', '.tsx']) {
      if (fs.existsSync(`${stripped}${ext}`)) return `${stripped}${ext}`;
    }
  }
  return null;
}

// 批次 3c：ai 顶层 6 旧 .js 路径必须全部消失（rename 后不得留兼容文件/转出口）。
const MIGRATED_AI_TOP_LEVEL_JS = [
  'src/shared/ai/aggregate-targets.js',
  'src/shared/ai/billable-request.js',
  'src/shared/ai/budget-config.js',
  'src/shared/ai/budget-forecast.js',
  'src/shared/ai/model-pricing.js',
  'src/shared/ai/models.js',
];

// 批次 3b：holidays 4 + pricing 9 旧 .js 路径必须全部消失（rename 后不得留兼容文件/转出口）。
const MIGRATED_HOLIDAY_PRICING_JS = [
  'src/shared/ai/holidays/builtin.js',
  'src/shared/ai/holidays/dates.js',
  'src/shared/ai/holidays/index.js',
  'src/shared/ai/holidays/validate.js',
  'src/shared/ai/pricing/cost.js',
  'src/shared/ai/pricing/evaluate.js',
  'src/shared/ai/pricing/expression-core.js',
  'src/shared/ai/pricing/expression.js',
  'src/shared/ai/pricing/index.js',
  'src/shared/ai/pricing/lexer.js',
  'src/shared/ai/pricing/parser.js',
  'src/shared/ai/pricing/validate.js',
  'src/shared/ai/pricing/variables.js',
];

// 批次 4a：auth 10 + settings 9 + audit-detail 6 旧 .js 路径必须全部消失（同路径 .ts）。
const MIGRATED_MODULES_JS = [
  'src/modules/auth/core/attempts.js',
  'src/modules/auth/core/sessions.js',
  'src/modules/auth/core/session-store.js',
  'src/modules/auth/core/totp.js',
  'src/modules/auth/core/two-factor.js',
  'src/modules/auth/core/service.js',
  'src/modules/auth/pat/format.js',
  'src/modules/auth/pat/repository.js',
  'src/modules/auth/pat/service.js',
  'src/modules/auth/pat/policy.js',
  'src/modules/settings/core/shared-deps.js',
  'src/modules/settings/pricing-service.js',
  'src/modules/settings/core/parse.js',
  'src/modules/settings/core/read-service.js',
  'src/modules/settings/core/service.js',
  'src/modules/settings/core/constants.js',
  'src/modules/settings/core/read-helpers.js',
  'src/modules/settings/core/validate-update.js',
  'src/modules/settings/update/update.js',
  'src/modules/audit-detail/core/sanitize.js',
  'src/modules/audit-detail/core/push.js',
  'src/modules/audit-detail/core/detail-builder.js',
  'src/modules/audit-detail/core/settings-only.js',
  'src/modules/audit-detail/core/settings.js',
  'src/modules/audit-detail/core/constants.js',
];

// 批次 4b：logs 13 + profile 14 旧 .js 路径必须全部消失（同路径 .ts）。
const MIGRATED_LOGS_PROFILE_JS = [
  'src/modules/logs/audit-export.js',
  'src/modules/logs/audit/insert.js',
  'src/modules/logs/audit/service.js',
  'src/modules/logs/queries/access-query.js',
  'src/modules/logs/queries/audit-query.js',
  'src/modules/logs/queries/filters.js',
  'src/modules/logs/queries/service.js',
  'src/modules/logs/traffic-stats/ai-aggregates.js',
  'src/modules/logs/traffic-stats/ai-channels.js',
  'src/modules/logs/traffic-stats/ai-queries.js',
  'src/modules/logs/traffic-stats/service.js',
  'src/modules/logs/traffic-stats/sql.js',
  'src/modules/logs/traffic-stats/window.js',
  'src/modules/profile/constants.js',
  'src/modules/profile/content/core.js',
  'src/modules/profile/content/format.js',
  'src/modules/profile/content/groups.js',
  'src/modules/profile/content/render.js',
  'src/modules/profile/content/sources.js',
  'src/modules/profile/interval.js',
  'src/modules/profile/normalize/core.js',
  'src/modules/profile/normalize/cycles.js',
  'src/modules/profile/normalize/entries.js',
  'src/modules/profile/normalize/groups.js',
  'src/modules/profile/normalize/parse.js',
  'src/modules/profile/normalize/settings.js',
  'src/modules/profile/service.js',
];

// 批次 4c：holidays 14 旧 .js 路径必须全部消失（同路径 .ts）。
const MIGRATED_HOLIDAY_JS = [
  'src/modules/holidays/constants.js',
  'src/modules/holidays/core/shared-deps.js',
  'src/modules/holidays/core/service.js',
  'src/modules/holidays/calendar.js',
  'src/modules/holidays/calendar-service.js',
  'src/modules/holidays/describe.js',
  'src/modules/holidays/remote-config.js',
  'src/modules/holidays/parse/index.js',
  'src/modules/holidays/fetch/index.js',
  'src/modules/holidays/fetch/state.js',
  'src/modules/holidays/fetch/document.js',
  'src/modules/holidays/window/index.js',
  'src/modules/holidays/window/snapshot.js',
  'src/modules/holidays/window/refresh.js',
];

// 批次 5a：b4 20 旧 .js 路径必须全部消失（同路径 .ts）。
const MIGRATED_B4_JS = [
  'src/modules/b4/agent/assets.js',
  'src/modules/b4/common/crypto.js',
  'src/modules/b4/common/errors.js',
  'src/modules/b4/common/settings.js',
  'src/modules/b4/hosts/series.js',
  'src/modules/b4/hosts/service.js',
  'src/modules/b4/hosts/store.js',
  'src/modules/b4/hosts/token.js',
  'src/modules/b4/install-links/store.js',
  'src/modules/b4/maintenance/service.js',
  'src/modules/b4/maintenance/store.js',
  'src/modules/b4/metrics/service.js',
  'src/modules/b4/monitors/service.js',
  'src/modules/b4/monitors/store.js',
  'src/modules/b4/report/service.js',
  'src/modules/b4/report/upgrade.js',
  'src/modules/b4/status-events/service.js',
  'src/modules/b4/status-events/store.js',
  'src/modules/b4/status-page/service.js',
  'src/modules/b4/status-page/store.js',
];

// 批次 5b：b3b notifications 10 + subscriptions 6 + 顶层 8 旧 .js 路径必须全部消失。
const MIGRATED_B3B_JS = [
  'src/modules/b3b/notifications/channels.js',
  'src/modules/b3b/notifications/delivery.js',
  'src/modules/b3b/notifications/delivery/deliver.js',
  'src/modules/b3b/notifications/delivery/errors.js',
  'src/modules/b3b/notifications/delivery/request.js',
  'src/modules/b3b/notifications/delivery/timing.js',
  'src/modules/b3b/notifications/normalize/index.js',
  'src/modules/b3b/notifications/normalize/readers.js',
  'src/modules/b3b/notifications/repository.js',
  'src/modules/b3b/notifications/service.js',
  'src/modules/b3b/subscriptions/engine.js',
  'src/modules/b3b/subscriptions/input.js',
  'src/modules/b3b/subscriptions/links.js',
  'src/modules/b3b/subscriptions/repository.js',
  'src/modules/b3b/subscriptions/service.js',
  'src/modules/b3b/subscriptions/views.js',
  'src/modules/b3b/crypto.js',
  'src/modules/b3b/etag.js',
  'src/modules/b3b/pagination.js',
  'src/modules/b3b/service.js',
  'src/modules/b3b/settings.js',
  'src/modules/b3b/subscription-id.js',
  'src/modules/b3b/substore-client.js',
  'src/modules/b3b/text.js',
  // 批次 5c：aggregates 顶层 13 + access-keys 6 + config-build 6 旧 .js 路径。
  'src/modules/b3b/aggregates/bind.js',
  'src/modules/b3b/aggregates/content.js',
  'src/modules/b3b/aggregates/gateway.js',
  'src/modules/b3b/aggregates/links.js',
  'src/modules/b3b/aggregates/normalize.js',
  'src/modules/b3b/aggregates/preview.js',
  'src/modules/b3b/aggregates/repository-data.js',
  'src/modules/b3b/aggregates/repository.js',
  'src/modules/b3b/aggregates/service-mutations.js',
  'src/modules/b3b/aggregates/service-profile.js',
  'src/modules/b3b/aggregates/service.js',
  'src/modules/b3b/aggregates/versions.js',
  'src/modules/b3b/aggregates/views.js',
  'src/modules/b3b/aggregates/access-keys/auth.js',
  'src/modules/b3b/aggregates/access-keys/migrate.js',
  'src/modules/b3b/aggregates/access-keys/model.js',
  'src/modules/b3b/aggregates/access-keys/repository.js',
  'src/modules/b3b/aggregates/access-keys/service.js',
  'src/modules/b3b/aggregates/access-keys/support.js',
  'src/modules/b3b/aggregates/config-build/collection-core.js',
  'src/modules/b3b/aggregates/config-build/file-content-core.js',
  'src/modules/b3b/aggregates/config-build/generate-core.js',
  'src/modules/b3b/aggregates/config-build/preview-core.js',
  'src/modules/b3b/aggregates/config-build/rules-content-core.js',
  'src/modules/b3b/aggregates/config-build/yaml.js',
  // 批次 5d：aggregates node-stats 12 + normalize 11 + stats 3 + tvbox-index 3 旧 .js 路径。
  'src/modules/b3b/aggregates/node-stats/decision.js',
  'src/modules/b3b/aggregates/node-stats/parse-singbox.js',
  'src/modules/b3b/aggregates/node-stats/parse-yaml.js',
  'src/modules/b3b/aggregates/node-stats/parser.js',
  'src/modules/b3b/aggregates/node-stats/payload.js',
  'src/modules/b3b/aggregates/node-stats/record.js',
  'src/modules/b3b/aggregates/node-stats/regions.js',
  'src/modules/b3b/aggregates/node-stats/repository.js',
  'src/modules/b3b/aggregates/node-stats/sequence.js',
  'src/modules/b3b/aggregates/node-stats/service.js',
  'src/modules/b3b/aggregates/node-stats/summarize.js',
  'src/modules/b3b/aggregates/node-stats/view.js',
  'src/modules/b3b/aggregates/normalize/ai-weights.js',
  'src/modules/b3b/aggregates/normalize/ai.js',
  'src/modules/b3b/aggregates/normalize/book-source.js',
  'src/modules/b3b/aggregates/normalize/common.js',
  'src/modules/b3b/aggregates/normalize/constants.js',
  'src/modules/b3b/aggregates/normalize/core.js',
  'src/modules/b3b/aggregates/normalize/file.js',
  'src/modules/b3b/aggregates/normalize/profile.js',
  'src/modules/b3b/aggregates/normalize/rules.js',
  'src/modules/b3b/aggregates/normalize/substore.js',
  'src/modules/b3b/aggregates/normalize/tvbox.js',
  'src/modules/b3b/aggregates/stats/formats.js',
  'src/modules/b3b/aggregates/stats/rows.js',
  'src/modules/b3b/aggregates/stats/stats.js',
  'src/modules/b3b/aggregates/tvbox-index/build.js',
  'src/modules/b3b/aggregates/tvbox-index/entries.js',
  'src/modules/b3b/aggregates/tvbox-index/resources.js',
  // 批次 5e：resources 顶层 23 个旧 .js 路径；批次 5f：子目录 22 个旧 .js 路径。
  'src/modules/b3b/resources/ai.js',
  'src/modules/b3b/resources/availability.js',
  'src/modules/b3b/resources/constants.js',
  'src/modules/b3b/resources/content.js',
  'src/modules/b3b/resources/context.js',
  'src/modules/b3b/resources/import-preview.js',
  'src/modules/b3b/resources/import.js',
  'src/modules/b3b/resources/intervals.js',
  'src/modules/b3b/resources/key-change.js',
  'src/modules/b3b/resources/kind-info.js',
  'src/modules/b3b/resources/context.ts',
  'src/modules/b3b/resources/kind-info.ts',
  'src/modules/b3b/resources/live-parse.js',
  'src/modules/b3b/resources/normalize.js',
  'src/modules/b3b/resources/operations.js',
  'src/modules/b3b/resources/repository.js',
  'src/modules/b3b/resources/service.js',
  'src/modules/b3b/resources/tvbox.js',
  'src/modules/b3b/resources/validation.js',
  'src/modules/b3b/resources/version-diff.js',
  'src/modules/b3b/resources/versions-service.js',
  'src/modules/b3b/resources/versions.js',
  'src/modules/b3b/resources/view.js',
  'src/modules/b3b/resources/window.js',
  'src/modules/b3b/resources/write.js',
  // 批次 5f：resources 子目录 ai-config 10 + normalize 6 + versions 6 旧 .js 路径（b3b 全 .ts）。
  'src/modules/b3b/resources/ai-config/common.js',
  'src/modules/b3b/resources/ai-config/endpoint-fields.js',
  'src/modules/b3b/resources/ai-config/endpoints.js',
  'src/modules/b3b/resources/ai-config/model-config.js',
  'src/modules/b3b/resources/ai-config/model-endpoints.js',
  'src/modules/b3b/resources/ai-config/model-fields.js',
  'src/modules/b3b/resources/ai-config/models.js',
  'src/modules/b3b/resources/ai-config/pricing-number.js',
  'src/modules/b3b/resources/ai-config/pricing.js',
  'src/modules/b3b/resources/ai-config/type-config-specs.js',
  'src/modules/b3b/resources/normalize/ai-model.js',
  'src/modules/b3b/resources/normalize/checks.js',
  'src/modules/b3b/resources/normalize/documents.js',
  'src/modules/b3b/resources/normalize/fields.js',
  'src/modules/b3b/resources/normalize/index.js',
  'src/modules/b3b/resources/normalize/tvbox.js',
  'src/modules/b3b/resources/versions/diff.js',
  'src/modules/b3b/resources/versions/payload.js',
  'src/modules/b3b/resources/versions/redact.js',
  'src/modules/b3b/resources/versions/restore.js',
  'src/modules/b3b/resources/versions/shared.js',
  'src/modules/b3b/resources/versions/summary.js',
];

// 批次 5g/5h：b3c 51 个旧 .js 路径必须全部消失（同路径 .ts）；b3c 递归 51/51 全 .ts。
const MIGRATED_B3C_JS = [
  'src/modules/b3c/book-source/challenge.js',
  'src/modules/b3c/book-source/constants.js',
  'src/modules/b3c/book-source/execute.js',
  'src/modules/b3c/book-source/export.js',
  'src/modules/b3c/book-source/fetch.js',
  'src/modules/b3c/book-source/notify.js',
  'src/modules/b3c/book-source/outcome.js',
  'src/modules/b3c/book-source/probe.js',
  'src/modules/b3c/book-source/rows.js',
  'src/modules/b3c/book-source/run.js',
  'src/modules/b3c/book-source/service.js',
  'src/modules/b3c/book-source/single.js',
  'src/modules/b3c/book-source/universe.js',
  'src/modules/b3c/book-source/views.js',
  'src/modules/b3c/subscription/directory.js',
  'src/modules/b3c/subscription/helpers.js',
  'src/modules/b3c/subscription/item.js',
  'src/modules/b3c/subscription/notify.js',
  'src/modules/b3c/subscription/probe.js',
  'src/modules/b3c/subscription/rows.js',
  'src/modules/b3c/subscription/run.js',
  'src/modules/b3c/subscription/service.js',
  'src/modules/b3c/subscription/views.js',
  'src/modules/b3c/ai/models.js',
  'src/modules/b3c/ai/service.js',
  'src/modules/b3c/ai/usage-export.js',
  'src/modules/b3c/ai/usage.js',
  'src/modules/b3c/check-run-view.js',
  'src/modules/b3c/check-runs/service.js',
  'src/modules/b3c/hash.js',
  'src/modules/b3c/ids.js',
  'src/modules/b3c/repository.js',
  'src/modules/b3c/safe-url.js',
  'src/modules/b3c/settings.js',
  'src/modules/b3c/tvbox/channel-sample.js',
  'src/modules/b3c/tvbox/constants.js',
  'src/modules/b3c/tvbox/execute.js',
  'src/modules/b3c/tvbox/fetch-domain.js',
  'src/modules/b3c/tvbox/fetch.js',
  'src/modules/b3c/tvbox/judge.js',
  'src/modules/b3c/tvbox/live-parse.js',
  'src/modules/b3c/tvbox/notify.js',
  'src/modules/b3c/tvbox/outcome.js',
  'src/modules/b3c/tvbox/preview.js',
  'src/modules/b3c/tvbox/probe.js',
  'src/modules/b3c/tvbox/rows.js',
  'src/modules/b3c/tvbox/run.js',
  'src/modules/b3c/tvbox/service.js',
  'src/modules/b3c/tvbox/summary.js',
  'src/modules/b3c/tvbox/targets.js',
  'src/modules/b3c/tvbox/universe.js',
];

// 批次 6a：b5a 10 个旧 .js 路径必须全部消失（同路径 .ts）；b5a 递归 10/10 全 .ts。
const MIGRATED_B5A_JS = [
  'src/modules/b5a/ai-chat/service.js',
  'src/modules/b5a/ai-chat/tool-data.js',
  'src/modules/b5a/gateway/access-log.js',
  'src/modules/b5a/gateway/body.js',
  'src/modules/b5a/gateway/dispatch-errors.js',
  'src/modules/b5a/gateway/dispatch-routes.js',
  'src/modules/b5a/gateway/dispatch.js',
  'src/modules/b5a/gateway/plugin.js',
  'src/modules/b5a/gateway/quota.js',
  'src/modules/b5a/gateway/runtime.js',
];

// 批次 6c：b5b/mcp 递归 47 个旧 .js 路径必须全部消失（同路径 .ts）；
// 顶层 23（6b）+ gateway 13 + upstream 11（6c）收口，b5b 整目录递归 0 .js。
const MIGRATED_B5B_JS = [
  'src/modules/b5b/mcp/admin-service.js',
  'src/modules/b5b/mcp/aggregation-service.js',
  'src/modules/b5b/mcp/builtin-config.js',
  'src/modules/b5b/mcp/builtin-view.js',
  'src/modules/b5b/mcp/cache.js',
  'src/modules/b5b/mcp/check-service.js',
  'src/modules/b5b/mcp/config.js',
  'src/modules/b5b/mcp/constants.js',
  'src/modules/b5b/mcp/crypto.js',
  'src/modules/b5b/mcp/export-service.js',
  'src/modules/b5b/mcp/normalize-server.js',
  'src/modules/b5b/mcp/normalize-validation.js',
  'src/modules/b5b/mcp/normalize.js',
  'src/modules/b5b/mcp/profiles.js',
  'src/modules/b5b/mcp/repository.js',
  'src/modules/b5b/mcp/resource-service.js',
  'src/modules/b5b/mcp/serialize.js',
  'src/modules/b5b/mcp/slug.js',
  'src/modules/b5b/mcp/test-call-service.js',
  'src/modules/b5b/mcp/text.js',
  'src/modules/b5b/mcp/token-scope.js',
  'src/modules/b5b/mcp/token-service.js',
  'src/modules/b5b/mcp/tools-service.js',
  'src/modules/b5b/mcp/gateway/audit.js',
  'src/modules/b5b/mcp/gateway/handler.js',
  'src/modules/b5b/mcp/gateway/headers.js',
  'src/modules/b5b/mcp/gateway/index.js',
  'src/modules/b5b/mcp/gateway/messages.js',
  'src/modules/b5b/mcp/gateway/paths.js',
  'src/modules/b5b/mcp/gateway/plugin.js',
  'src/modules/b5b/mcp/gateway/rpc.js',
  'src/modules/b5b/mcp/gateway/state-rate-limit.js',
  'src/modules/b5b/mcp/gateway/state-streams.js',
  'src/modules/b5b/mcp/gateway/state.js',
  'src/modules/b5b/mcp/gateway/tools-call.js',
  'src/modules/b5b/mcp/gateway/tools-list.js',
  'src/modules/b5b/mcp/upstream/api.js',
  'src/modules/b5b/mcp/upstream/constants.js',
  'src/modules/b5b/mcp/upstream/index.js',
  'src/modules/b5b/mcp/upstream/messages.js',
  'src/modules/b5b/mcp/upstream/session-http.js',
  'src/modules/b5b/mcp/upstream/session-sse-stream.js',
  'src/modules/b5b/mcp/upstream/session-sse.js',
  'src/modules/b5b/mcp/upstream/session-stdio.js',
  'src/modules/b5b/mcp/upstream/session-ws.js',
  'src/modules/b5b/mcp/upstream/tools.js',
  'src/modules/b5b/mcp/upstream/upstream-http.js',
];

// 批次 6d/6e：b6a 顶层 15 + public 7 个旧 .js 路径必须全部消失（同路径 .ts）。
const MIGRATED_B6A_JS = [
  'src/modules/b6a/access-log.js',
  'src/modules/b6a/cert-notices.js',
  'src/modules/b6a/expiry-notices.js',
  'src/modules/b6a/host-alert-dispatch.js',
  'src/modules/b6a/host-alert-format.js',
  'src/modules/b6a/host-alerts.js',
  'src/modules/b6a/host-offline-alerts.js',
  'src/modules/b6a/lifecycle.js',
  'src/modules/b6a/maintenance-notify.js',
  'src/modules/b6a/monitor-notify.js',
  'src/modules/b6a/notifications.js',
  'src/modules/b6a/resource-changed.js',
  'src/modules/b6a/tasks-monitor.js',
  'src/modules/b6a/tasks-support.js',
  'src/modules/b6a/tasks.js',
  // 批次 6e：b6a/public 7 个旧 .js 路径（b6a 递归 22/22 收口）。
  'src/modules/b6a/public/access.js',
  'src/modules/b6a/public/cache.js',
  'src/modules/b6a/public/content.js',
  'src/modules/b6a/public/plugin.js',
  'src/modules/b6a/public/source.js',
  'src/modules/b6a/public/tvbox-builder.js',
  'src/modules/b6a/public/util.js',
];

// 批次 7a/7b：contracts 49 个旧 .js 路径必须全部消失（同路径 .ts；批次 7b 后 49/49 收口）。
const MIGRATED_CONTRACTS_JS = [
  'src/http/fastify/contracts/access-token-contracts.js',
  'src/http/fastify/contracts/aggregates-contracts.js',
  'src/http/fastify/contracts/aggregates-key-schemas.js',
  'src/http/fastify/contracts/aggregates-routes-contracts.js',
  'src/http/fastify/contracts/aggregates-schemas.js',
  'src/http/fastify/contracts/aggregates-version-schemas.js',
  'src/http/fastify/contracts/ai-sampling-contracts.js',
  'src/http/fastify/contracts/auth-contracts.js',
  'src/http/fastify/contracts/b3c-ai-schemas.js',
  'src/http/fastify/contracts/b3c-book-source-schemas.js',
  'src/http/fastify/contracts/b3c-check-schemas.js',
  'src/http/fastify/contracts/b3c-contracts.js',
  'src/http/fastify/contracts/b3c-subscription-schemas.js',
  'src/http/fastify/contracts/b3c-tvbox-schemas.js',
  'src/http/fastify/contracts/b3c-view-common.js',
  'src/http/fastify/contracts/b3c-view-schemas.js',
  'src/http/fastify/contracts/b4-common-contracts.js',
  'src/http/fastify/contracts/b4-hosts-contracts.js',
  'src/http/fastify/contracts/b4-hosts-routes-contracts.js',
  'src/http/fastify/contracts/b4-maintenance-contracts.js',
  'src/http/fastify/contracts/b4-monitors-contracts.js',
  'src/http/fastify/contracts/b4-status-events-contracts.js',
  'src/http/fastify/contracts/b4-status-pages-contracts.js',
  'src/http/fastify/contracts/b5a-ai-chat-contracts.js',
  'src/http/fastify/contracts/b5b-mcp-base-schemas.js',
  // 批次 7b：contracts 其余 24 个旧 .js 路径（contracts 收口）。
  'src/http/fastify/contracts/b5b-mcp-common-schemas.js',
  'src/http/fastify/contracts/b5b-mcp-contracts.js',
  'src/http/fastify/contracts/b5b-mcp-entity-schemas.js',
  'src/http/fastify/contracts/b5b-mcp-request-schemas.js',
  'src/http/fastify/contracts/b5b-mcp-response-schemas.js',
  'src/http/fastify/contracts/b5b-mcp-routes-registry.js',
  'src/http/fastify/contracts/b5b-mcp-view-schemas.js',
  'src/http/fastify/contracts/backup-auto-contracts.js',
  'src/http/fastify/contracts/common-contracts.js',
  'src/http/fastify/contracts/holiday-contracts.js',
  'src/http/fastify/contracts/index.js',
  'src/http/fastify/contracts/logs-contracts.js',
  'src/http/fastify/contracts/notifications-contracts.js',
  'src/http/fastify/contracts/resources-ai-schemas.js',
  'src/http/fastify/contracts/resources-contracts.js',
  'src/http/fastify/contracts/resources-routes-contracts.js',
  'src/http/fastify/contracts/resources-schemas.js',
  'src/http/fastify/contracts/runtime-params.js',
  'src/http/fastify/contracts/settings-contracts.js',
  'src/http/fastify/contracts/subscriptions-contracts.js',
  'src/http/fastify/contracts/subscriptions-routes-contracts.js',
  'src/http/fastify/contracts/subscriptions-schemas.js',
  'src/http/fastify/contracts/traffic-contracts.js',
  'src/http/fastify/contracts/two-factor-contracts.js',
];

// 批次 7c/7d：routes 41 个旧 .js 路径必须全部消失（同路径 .ts；批次 7d 后 routes 收口）。
const MIGRATED_ROUTES_JS = [
  'src/http/fastify/routes/access-token-routes.js',
  'src/http/fastify/routes/aggregates-handlers.js',
  'src/http/fastify/routes/aggregates-key-handlers.js',
  'src/http/fastify/routes/aggregates-key-routes.js',
  'src/http/fastify/routes/aggregates-routes.js',
  'src/http/fastify/routes/ai-sampling-routes.js',
  'src/http/fastify/routes/audit-helper.js',
  'src/http/fastify/routes/b3b-helpers.js',
  'src/http/fastify/routes/b3c-ai-routes.js',
  'src/http/fastify/routes/b3c-check-runs-routes.js',
  'src/http/fastify/routes/b3c-check-view-routes.js',
  'src/http/fastify/routes/b4-external-helpers.js',
  'src/http/fastify/routes/b4-external-routes.js',
  'src/http/fastify/routes/b4-hosts-routes.js',
  'src/http/fastify/routes/b4-maintenance-routes.js',
  'src/http/fastify/routes/b4-monitors-routes.js',
  'src/http/fastify/routes/b4-route-utils.js',
  'src/http/fastify/routes/b4-status-events-routes.js',
  'src/http/fastify/routes/b4-status-pages-routes.js',
  'src/http/fastify/routes/b5a-ai-chat-routes.js',
  'src/http/fastify/routes/b5b-mcp-aggregations-handlers.js',
  // 批次 7d：routes 其余 20 个旧 .js 路径（routes 41/41 收口）。
  'src/http/fastify/routes/b5b-mcp-aggregations-routes.js',
  'src/http/fastify/routes/b5b-mcp-route-utils.js',
  'src/http/fastify/routes/b5b-mcp-routes.js',
  'src/http/fastify/routes/b5b-mcp-servers-handlers.js',
  'src/http/fastify/routes/b5b-mcp-servers-routes.js',
  'src/http/fastify/routes/b5b-mcp-tokens-routes.js',
  'src/http/fastify/routes/backup-auto-routes.js',
  'src/http/fastify/routes/holiday-routes.js',
  'src/http/fastify/routes/logs-routes.js',
  'src/http/fastify/routes/notifications-routes.js',
  'src/http/fastify/routes/pat-cookie-only.js',
  'src/http/fastify/routes/resources-ai-routes.js',
  'src/http/fastify/routes/resources-route-utils.js',
  'src/http/fastify/routes/resources-routes.js',
  'src/http/fastify/routes/resources-tvbox-routes.js',
  'src/http/fastify/routes/resources-version-routes.js',
  'src/http/fastify/routes/route-helpers.js',
  'src/http/fastify/routes/settings-routes.js',
  'src/http/fastify/routes/subscriptions-routes.js',
  'src/http/fastify/routes/two-factor-routes.js',
];
// 批次 7d 后 routes 目录 41 文件全部 .ts、0 个 .js（routes 收口）。
const ROUTES_REMAINING_JS: string[] = [];

// 批次 7e：src/http/fastify 顶层 22 个旧 .js 路径必须全部消失（同路径 .ts）。
const MIGRATED_FASTIFY_TOP_LEVEL_JS = [
  'src/http/fastify/access-log.js',
  'src/http/fastify/auth.js',
  'src/http/fastify/auth-routes.js',
  'src/http/fastify/csrf.js',
  'src/http/fastify/error-details.js',
  'src/http/fastify/errors.js',
  'src/http/fastify/external-framework.js',
  'src/http/fastify/health.js',
  'src/http/fastify/json-parser.js',
  'src/http/fastify/pat-audit.js',
  'src/http/fastify/pat-auth.js',
  'src/http/fastify/pat-rate-limit.js',
  'src/http/fastify/query-parser.js',
  'src/http/fastify/query-semantics.js',
  'src/http/fastify/rate-limit.js',
  'src/http/fastify/request-guards.js',
  'src/http/fastify/request-id.js',
  'src/http/fastify/route-path.js',
  'src/http/fastify/security.js',
  'src/http/fastify/static.js',
  'src/http/fastify/surface.js',
  'src/http/fastify/text.js',
];
const FASTIFY_TOP_REMAINING_JS: string[] = [];

// 批次 7f：infra 11 + composition 8 + entry 1 的旧 .js 全部迁移，目录必须 0 个 .js。
const MIGRATED_INFRA_JS = [
  'src/infra/access-log-detail.js',
  'src/infra/banners.js',
  'src/infra/client-ip.js',
  'src/infra/config.js',
  'src/infra/errors.js',
  'src/infra/logger.js',
  'src/infra/outbound-http.js',
  'src/infra/passwords.js',
  'src/infra/proxy-socket.js',
  'src/infra/public-url.js',
  'src/infra/substore-embedded.js',
];
const MIGRATED_COMPOSITION_JS = [
  'src/composition/b3a-services.js',
  'src/composition/b3b-services.js',
  'src/composition/b3c-services.js',
  'src/composition/b4-services.js',
  'src/composition/b5a-services.js',
  'src/composition/b5b-services.js',
  'src/composition/fastify-app.js',
  'src/composition/runtime-services.js',
];
const MIGRATED_ENTRY_JS = ['src/entry/fastify-entry.js'];
const INFRA_REMAINING_JS: string[] = [];
const COMPOSITION_REMAINING_JS: string[] = [];
const ENTRY_REMAINING_JS: string[] = [];

// 批次 7f：infra 12/0、composition 9/0、entry 1/0；三目录分项断言，不混算。
function assertTopLevelDirTsOnly(dir: string, remainingJs: string[], expectedTs: number): void {
  const names = fs
    .readdirSync(path.join(root, dir), { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort();
  assert.deepEqual(
    names.filter((name) => name.endsWith('.js')),
    [...remainingJs].sort(),
    `${dir} 不得残留 .js`,
  );
  assert.equal(
    names.filter((name) => name.endsWith('.ts')).length,
    expectedTs,
    `${dir} 必须 ${expectedTs} 个 .ts`,
  );
  assert.equal(names.filter((name) => name.endsWith('.js')).length, 0, `${dir} 必须 0 个 .js`);
}

function assertInfraCompositionEntryMigratedDirs() {
  assertTopLevelDirTsOnly('src/infra', INFRA_REMAINING_JS, dirTs('src/infra'));
  assertTopLevelDirTsOnly('src/composition', COMPOSITION_REMAINING_JS, dirTs('src/composition'));
  assertTopLevelDirTsOnly('src/entry', ENTRY_REMAINING_JS, dirTs('src/entry'));
  // routes/contracts 不被误伤：仍是 46/0 与 54/0。
  const countTs = (dir: string) =>
    fs
      .readdirSync(path.join(root, dir), { withFileTypes: true })
      .filter((item) => item.isFile() && item.name.endsWith('.ts')).length;
  assert.equal(
    countTs('src/http/fastify/routes'),
    dirTs('src/http/fastify/routes'),
    'routes 必须仍为 46 个 .ts',
  );
  assert.equal(
    countTs('src/http/fastify/contracts'),
    dirTs('src/http/fastify/contracts'),
    'contracts 必须仍为 54 个 .ts',
  );
}

// 批次 7a/7b：contracts 顶层 49/49 .ts、0 .js（contracts 收口）；分项断言不得互相掩盖。
function assertContractsMigratedDirs() {
  const dir = path.join(root, 'src/http/fastify/contracts');
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const ts = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
    .map((entry) => entry.name)
    .sort();
  const js = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.js'))
    .map((entry) => entry.name)
    .sort();
  assert.equal(ts.length, dirTs('src/http/fastify/contracts'), 'contracts 必须恰为 54 个 .ts');
  assert.deepEqual(js, [], 'contracts 目录不得残留 .js（无兼容文件/双轨）');
  assert.equal(ts.length, dirTs('src/http/fastify/contracts'), 'contracts 目录必须恰为 54 个文件');
}

// 批次 7d：routes 顶层 41/41 .ts、0 .js（routes 收口）；41 个旧 .js 均不存在。
function assertRoutesMigratedDirs() {
  const dir = path.join(root, 'src/http/fastify/routes');
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const ts = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
    .map((entry) => entry.name)
    .sort();
  const js = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.js'))
    .map((entry) => entry.name)
    .sort();
  assert.equal(ts.length, dirTs('src/http/fastify/routes'), 'routes 必须恰为 46 个 .ts');
  assert.deepEqual(js, [...ROUTES_REMAINING_JS].sort(), 'routes 目录不得残留 .js');
  assert.equal(js.length, 0, 'routes 目录必须 0 个 .js');
  assert.equal(
    ts.length,
    dirTs('src/http/fastify/routes'),
    'routes 目录必须恰为 46 个源文件（46 .ts + 0 .js）',
  );
}

// 批次 7e：fastify 顶层 22/22 .ts、0 .js（fastify 顶层收口）；22 个旧 .js 均不存在。
function assertFastifyTopMigratedDirs() {
  const dir = path.join(root, 'src/http/fastify');
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const ts = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
    .map((entry) => entry.name)
    .sort();
  const js = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.js'))
    .map((entry) => entry.name)
    .sort();
  assert.equal(
    ts.length,
    dirTopTs('src/http/fastify'),
    'fastify 顶层必须恰为 22 个 .ts（批次 7e 收口）',
  );
  assert.deepEqual(js, [...FASTIFY_TOP_REMAINING_JS].sort(), 'fastify 顶层不得残留 .js');
  assert.equal(js.length, 0, 'fastify 顶层必须 0 个 .js');
  assert.equal(
    ts.length,
    dirTopTs('src/http/fastify'),
    'fastify 顶层必须恰为 22 个源文件（22 .ts + 0 .js）',
  );
}

// 批次 6e：b6a 顶层 15/15 + public 7/7，递归 22/22 .ts、0 .js（b6a 收口）。
// 分项（顶层/public）与递归分别断言，不得用单一递归计数掩盖某一侧漏检。
function assertB6aMigratedDirs() {
  const dir = path.join(root, 'src/modules/b6a');
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const topJs = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.js'))
    .map((entry) => entry.name);
  const topTs = entries.filter((entry) => entry.isFile() && entry.name.endsWith('.ts')).length;
  assert.deepEqual(topJs, [], 'b6a 顶层不得残留 .js（无兼容文件/双轨）');
  assert.equal(
    topTs,
    dirTopTs('src/modules/b6a'),
    'b6a 顶层必须恰为 18 个 .ts（B 批 2/3 新增 notify-delivery-queue.ts、C2 新增 mcp-patrol.ts、4.30 体检批 1 新增 tasks-status-events.ts）',
  );
  const publicEntries = fs.readdirSync(path.join(dir, 'public'), { withFileTypes: true });
  const publicJs = publicEntries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.js'))
    .map((entry) => entry.name);
  assert.deepEqual(publicJs, [], 'b6a/public 不得残留 .js（批次 6e 后全 .ts）');
  assert.equal(
    publicEntries.filter((entry) => entry.isFile() && entry.name.endsWith('.ts')).length,
    dirTs('src/modules/b6a/public'),
    'b6a/public 必须恰为 7 个 .ts（批次 6e 收口）',
  );
  const recursive = fs.readdirSync(dir, { recursive: true });
  assert.equal(
    recursive.filter((entry) => String(entry).endsWith('.js')).length,
    0,
    'b6a 递归不得残留 .js（批次 6e 后 22/22 全 .ts）',
  );
  assert.equal(
    recursive.filter((entry) => String(entry).endsWith('.ts')).length,
    dirTs('src/modules/b6a'),
    'b6a 递归 .ts 必须恰为 26 个（顶层 19 + public 7）',
  );
}

// 批次 6c：b5b/mcp 递归 47/47 .ts、0 .js；gateway 13 .ts/0 .js、upstream 11 .ts/0 .js。
function assertB5bMcpMigratedDirs() {
  const dir = path.join(root, 'src/modules/b5b/mcp');
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const topJs = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.js'))
    .map((entry) => entry.name);
  const topTs = entries.filter((entry) => entry.isFile() && entry.name.endsWith('.ts')).length;
  assert.deepEqual(topJs, [], 'b5b/mcp 顶层不得残留 .js（无兼容文件/双轨）');
  assert.equal(
    topTs,
    dirTopTs('src/modules/b5b/mcp'),
    'b5b/mcp 顶层必须恰为 26 个 .ts（批次 6b 收口）',
  );
  for (const [sub, expected] of [
    ['gateway', dirTs('src/modules/b5b/mcp/gateway')],
    ['upstream', dirTs('src/modules/b5b/mcp/upstream')],
  ] as const) {
    const subEntries = fs.readdirSync(path.join(dir, sub), { withFileTypes: true });
    const js = subEntries.filter((entry) => entry.isFile() && entry.name.endsWith('.js')).length;
    const ts = subEntries.filter((entry) => entry.isFile() && entry.name.endsWith('.ts')).length;
    assert.equal(js, 0, `b5b/mcp/${sub} 不得残留 .js（批次 6c 后全 .ts）`);
    assert.equal(ts, expected, `b5b/mcp/${sub} 必须恰为 ${expected} 个 .ts（批次 6c 收口）`);
  }
  const recursive = fs.readdirSync(dir, { recursive: true });
  assert.equal(
    recursive.filter((entry) => String(entry).endsWith('.js')).length,
    0,
    'b5b/mcp 递归不得残留 .js（批次 6c 后 47/47 全 .ts）',
  );
  assert.equal(
    recursive.filter((entry) => String(entry).endsWith('.ts')).length,
    dirTs('src/modules/b5b/mcp'),
    'b5b/mcp 递归必须恰为 52 个 .ts（顶层 26 + gateway 15 + upstream 11）',
  );
}

function assertModuleSubdirTsOnly(relDir: string, expectedTs: number) {
  const files = walk(path.join(root, relDir)).map((file) => rel(file));
  const js = files.filter((file) => file.endsWith('.js'));
  const ts = files.filter((file) => file.endsWith('.ts'));
  assert.deepEqual(js, [], `${relDir} 递归不得有 .js（无兼容文件/双轨）`);
  assert.equal(ts.length, expectedTs, `${relDir} 必须恰为 ${expectedTs} 个 .ts`);
}

// 批次 5c/5d：aggregates 顶层 13 个 .ts / 0 个 .js；5d 后整目录递归 54/54 .ts、0 个 .js。
function assertB3bAggregatesTopLevelTsOnly(expectedTs: number) {
  const entries = fs.readdirSync(path.join(root, 'src/modules/b3b/aggregates'), {
    withFileTypes: true,
  });
  const names = [];
  for (const entry of entries) {
    if (entry.isFile()) names.push(entry.name);
  }
  const js = [];
  let ts = 0;
  for (const name of names) {
    if (name.endsWith('.js')) js.push(name);
    if (name.endsWith('.ts')) ts += 1;
  }
  assert.deepEqual(js, [], 'src/modules/b3b/aggregates 顶层不得有 .js');
  assert.equal(ts, expectedTs, `src/modules/b3b/aggregates 顶层必须恰为 ${expectedTs} 个 .ts`);
}

function assertB3bAggregatesMigratedTsOnly() {
  assertB3bAggregatesTopLevelTsOnly(dirTopTs('src/modules/b3b/aggregates'));
  // 批次 5d：aggregates 递归 54 个 .ts（13 + access-keys 6 + config-build 6 + 5d 29）、0 个 .js；
  // resources 见 assertB3bResourcesMigratedDirs（5f 起递归 45/45）。
  assertModuleDirTsOnly('b3b/aggregates', dirTs('src/modules/b3b/aggregates')); // 015 测速新增 speedtest/ 14 个
}

// 批次 5f：resources 递归 47/47 .ts、0 .js（顶层 23 + ai-config 10 + normalize 6 + versions 6）。
function assertB3bResourcesTopLevelTsOnly(expectedTs: number) {
  const files = walk(path.join(root, 'src/modules/b3b/resources')).map((file) => rel(file));
  const js = files.filter((file) => file.endsWith('.js'));
  assert.deepEqual(js, [], 'src/modules/b3b/resources 递归不得有 .js');
  assertModuleSubdirTsOnly('src/modules/b3b/resources', expectedTs);
}

function assertB3bTopLevelTsOnly(expectedTs: number) {
  const entries = fs.readdirSync(path.join(root, 'src/modules/b3b'), { withFileTypes: true });
  const js = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.js'))
    .map((entry) => entry.name);
  const ts = entries.filter((entry) => entry.isFile() && entry.name.endsWith('.ts')).length;
  assert.deepEqual(js, [], 'src/modules/b3b 顶层不得有 .js');
  assert.equal(ts, expectedTs, `src/modules/b3b 顶层必须恰为 ${expectedTs} 个 .ts`);
}

function assertModuleDirTsOnly(dir: string, expectedTs: number) {
  const files = walk(path.join(root, 'src/modules', dir)).map((file) => rel(file));
  const js = files.filter((file) => file.endsWith('.js'));
  const ts = files.filter((file) => file.endsWith('.ts'));
  assert.deepEqual(js, [], `src/modules/${dir} 递归不得有 .js（无兼容文件/双轨）`);
  assert.equal(ts.length, expectedTs, `src/modules/${dir} 必须恰为 ${expectedTs} 个 .ts`);
}

function assertSharedTopLevelTsOnly(expectedTs: number) {
  const entries = fs.readdirSync(path.join(root, 'src/shared'), { withFileTypes: true });
  const js = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.js'))
    .map((entry) => entry.name);
  const ts = entries.filter((entry) => entry.isFile() && entry.name.endsWith('.ts')).length;
  assert.deepEqual(js, [], 'src/shared 顶层不得有 .js');
  assert.equal(ts, expectedTs, `src/shared 顶层必须恰为 ${expectedTs} 个 .ts`);
}

function assertAiTopLevelTsOnly(expectedTs: number) {
  const entries = fs.readdirSync(path.join(root, 'src/shared/ai'), { withFileTypes: true });
  const js = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.js'))
    .map((entry) => entry.name);
  const ts = entries.filter((entry) => entry.isFile() && entry.name.endsWith('.ts')).length;
  assert.deepEqual(js, [], 'src/shared/ai 顶层不得有 .js（无兼容文件/双轨）');
  assert.equal(ts, expectedTs, `src/shared/ai 顶层必须恰为 ${expectedTs} 个 .ts`);
}

function assertSharedTreeTsOnly(expectedTs: number) {
  const files = walk(path.join(root, 'src/shared'));
  const js = files.map((file) => rel(file)).filter((file) => file.endsWith('.js'));
  const ts = files.filter((file) => file.endsWith('.ts')).length;
  assert.deepEqual(js, [], 'src/shared 递归不得有 .js');
  assert.equal(ts, expectedTs, `src/shared 递归必须恰为 ${expectedTs} 个 .ts`);
}

function assertMigratedAiDir(dir: string, expectedTs: number) {
  const entries = fs.readdirSync(path.join(root, 'src/shared/ai', dir), { withFileTypes: true });
  const js = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.js'))
    .map((entry) => entry.name);
  const ts = entries.filter((entry) => entry.isFile() && entry.name.endsWith('.ts')).length;
  assert.deepEqual(js, [], `src/shared/ai/${dir} 不得有 .js（无兼容文件/双轨）`);
  assert.equal(ts, expectedTs, `src/shared/ai/${dir} 必须恰为 ${expectedTs} 个 .ts`);
}

// 批次 5f：resources 递归 47/47 .ts、0 .js（顶层 23 + 子目录 22）。
function assertB3bResourcesMigratedDirs() {
  assertB3bResourcesTopLevelTsOnly(dirTs('src/modules/b3b/resources'));
}

// 批次 7c：contracts/routes 迁移目录与旧 .js 路径统一断言（测试体保持 ≤60 行）。
function assertMigratedSourceTrees() {
  assertContractsMigratedDirs();
  // 批次 7d：routes 41/41 .ts（收口），0 个 .js。
  assertRoutesMigratedDirs();
  // 批次 7e：fastify 顶层 22/22 .ts（收口），0 个 .js。
  assertFastifyTopMigratedDirs();
  // 批次 7f：infra 11/0、composition 8/0、entry 1/0（批次 7 收口）。
  assertInfraCompositionEntryMigratedDirs();
  assertMigratedJsPathsAbsent();
}

function assertMigratedJsPathsAbsent() {
  for (const old of [
    ...MIGRATED_AI_TOP_LEVEL_JS,
    ...MIGRATED_HOLIDAY_PRICING_JS,
    ...MIGRATED_MODULES_JS,
    ...MIGRATED_LOGS_PROFILE_JS,
    ...MIGRATED_HOLIDAY_JS,
    ...MIGRATED_B4_JS,
    ...MIGRATED_B3B_JS,
    ...MIGRATED_B3C_JS,
    ...MIGRATED_B5A_JS,
    ...MIGRATED_B5B_JS,
    ...MIGRATED_B6A_JS,
    ...MIGRATED_CONTRACTS_JS,
    ...MIGRATED_ROUTES_JS,
    ...MIGRATED_FASTIFY_TOP_LEVEL_JS,
    ...MIGRATED_INFRA_JS,
    ...MIGRATED_COMPOSITION_JS,
    ...MIGRATED_ENTRY_JS,
  ]) {
    assert.equal(fs.existsSync(path.join(root, old)), false, `${old} 必须不存在`);
  }
}

test('旧文件/旧门面/旧 DB 全部不存在；src 根 0 个 .js', () => {
  for (const file of REMOVED_FILES) {
    assert.equal(fs.existsSync(path.join(root, file)), false, `${file} 必须不存在`);
  }
  for (const name of OLD_ROOT_FACADES) {
    assert.equal(
      fs.existsSync(path.join(root, `src/${name}.js`)),
      false,
      `src/${name}.js 必须不存在`,
    );
  }
  const rootJs = fs
    .readdirSync(path.join(root, 'src'), { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.js'))
    .map((entry) => entry.name);
  assert.deepEqual(rootJs, [], 'src 根不得有 .js');
  // 批次 2：shared 顶层 25 个文件全部迁 .ts，不得保留 .js 兼容文件/转出口（F-15）。
  assertSharedTopLevelTsOnly(dirTopTs('src/shared'));
  // 批次 3a：src/shared/ai/protocol 18 个文件全部迁 .ts，不得保留 .js 兼容文件/转出口（F-03）。
  assertMigratedAiDir('protocol', dirTs('src/shared/ai/protocol'));
  const aiJs = fs
    .readdirSync(path.join(root, 'src/shared/ai'), { recursive: true })
    .map((entry) => String(entry).split(path.sep).join('/'))
    .filter((rel) => rel.endsWith('.js'));
  assert.deepEqual(aiJs, [], 'src/shared/ai 递归不得残留 .js（批次 3c 后全 .ts）');
  // 批次 3b：holidays 4 + pricing 9 全部迁 .ts，不得保留 .js 兼容文件/转出口（F-03）。
  assertMigratedAiDir('holidays', dirTs('src/shared/ai/holidays'));
  assertMigratedAiDir('pricing', dirTs('src/shared/ai/pricing'));
  // 批次 3c：ai 顶层 6 文件全部迁 .ts，src/shared 递归 62/62 全 .ts。
  assertAiTopLevelTsOnly(dirTopTs('src/shared/ai'));
  assertSharedTreeTsOnly(dirTs('src/shared'));
  // 批次 4a：auth 10 + settings 9 + audit-detail 6 全部迁 .ts，递归 0 个 .js。
  assertModuleDirTsOnly('auth', dirTs('src/modules/auth'));
  assertModuleDirTsOnly('settings', dirTs('src/modules/settings'));
  assertModuleDirTsOnly('audit-detail', dirTs('src/modules/audit-detail'));
  // 批次 4b：logs 13 + profile 14 全部迁 .ts，递归 0 个 .js。
  assertModuleDirTsOnly('logs', dirTs('src/modules/logs'));
  assertModuleDirTsOnly('profile', dirTs('src/modules/profile'));
  // 批次 4c：holidays 14 全部迁 .ts，递归 0 个 .js。
  assertModuleDirTsOnly('holidays', dirTs('src/modules/holidays'));
  // 批次 5a：b4 20 全部迁 .ts，递归 0 个 .js。
  assertModuleDirTsOnly('b4', dirTs('src/modules/b4'));
  // 批次 5b/5c/5d/5e/5f：b3b 只断言已迁移文件/子目录；resources 递归 47/47 .ts。
  assertModuleSubdirTsOnly('src/modules/b3b/notifications', dirTs('src/modules/b3b/notifications'));
  assertModuleSubdirTsOnly('src/modules/b3b/subscriptions', dirTs('src/modules/b3b/subscriptions'));
  assertB3bTopLevelTsOnly(dirTopTs('src/modules/b3b'));
  assertB3bAggregatesMigratedTsOnly();
  // 批次 5f：resources 递归 47/47 .ts、0 .js。
  assertB3bResourcesMigratedDirs();
  // 批次 5g/5h：b3c 递归 51/51 全部 .ts、0 .js（b3c 收口，不再允许任何 b3c .js）。
  assertModuleSubdirTsOnly('src/modules/b3c', dirTs('src/modules/b3c'));
  // 批次 6a：b5a 递归 10/10 全部 .ts、0 .js（b5a 收口，不再允许任何 b5a .js）。
  assertModuleSubdirTsOnly('src/modules/b5a', dirTs('src/modules/b5a'));
  // 批次 6c：b5b/mcp 递归 47/47 .ts、0 .js；gateway 13/0、upstream 11/0。
  assertB5bMcpMigratedDirs();
  // 批次 6e：b6a 顶层 15/15 + public 7/7，递归 22/22 .ts、0 .js（b6a 收口）。
  assertB6aMigratedDirs();
  // 批次 7c：contracts/routes 迁移目录与旧 .js 路径统一断言。
  assertMigratedSourceTrees();
});

test('相对 import 目标真实存在，且不指向已删除路径（文件+行号）', () => {
  const removedAbs = new Set(REMOVED_FILES.map((file) => path.join(root, file)));
  const failures = [];
  const IMPORT_FIXTURES = new Set([
    'test/layer-check.test.ts',
    'test/import-cycles-library.test.ts',
  ]);
  for (const file of sourceFiles()) {
    if (IMPORT_FIXTURES.has(rel(file))) continue;
    const source = fs.readFileSync(file, 'utf8');
    let match;
    SPEC_RE.lastIndex = 0;
    while ((match = SPEC_RE.exec(source))) {
      const target = resolveSpecifier(file, match[1]);
      const line = source.slice(0, match.index).split('\n').length;
      if (!target) {
        failures.push(`${rel(file)}:${line} 无法解析 ${match[1]}`);
        continue;
      }
      if (removedAbs.has(target)) {
        failures.push(`${rel(file)}:${line} 指向已删除路径 ${rel(target)}`);
      }
    }
  }
  assert.deepEqual(failures, [], failures.join('\n'));
});

test('源码/脚本/文档/角色/skill 无旧入口/旧开关/旧符号（历史白名单除外）', () => {
  const current = [
    ...walk(path.join(root, 'src')),
    ...walk(path.join(root, 'scripts')),
    ...walk(path.join(root, 'e2e')),
    path.join(root, 'server.ts'),
    ...CURRENT_DOCS.map((file) => path.join(root, file)),
    ...CURRENT_ROLE_FILES.map((file) => path.join(root, file)),
  ];
  const hits: string[] = [];
  for (const file of current) {
    if (!fs.existsSync(file)) continue;
    const relPath = rel(file);
    if (HISTORICAL_DIRS.some((prefix) => relPath.startsWith(prefix))) continue;
    const source = fs.readFileSync(file, 'utf8');
    source.split('\n').forEach((line, index) => {
      if (FORBIDDEN_SYMBOLS.test(line)) hits.push(`${relPath}:${index + 1} ${line.trim()}`);
    });
  }
  assert.deepEqual(hits, [], hits.join('\n'));
});

test('运行时依赖治理与 Docker healthcheck 不变', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
  assertRuntimeDependencyGovernance(pkg, 'package.json');
  assertLockfileDependencies(pkg, lock, 'package-lock.json');
  const dockerfile = fs.readFileSync(path.join(root, 'Dockerfile'), 'utf8');
  assert.match(dockerfile, /HEALTHCHECK[\s\S]*?\/health/);
  for (const file of ['e2e/playwright.config.ts', 'e2e/ui-check.config.ts']) {
    assert.match(fs.readFileSync(path.join(root, file), 'utf8'), /\/health/, file);
  }
});

test('node:http 运行期 import 只允许代理 socket 与出站探测', () => {
  const allowed = new Set([
    'src/infra/proxy-socket.ts',
    'src/modules/monitor-services/probe-http.ts',
  ]);
  const hits: string[] = [];
  for (const file of walk(path.join(root, 'src'))) {
    const relPath = rel(file);
    const source = fs.readFileSync(file, 'utf8');
    if (
      /from\s+['"]node:http['"]|import\(\s*['"]node:http['"]\s*\)/.test(source) &&
      !allowed.has(relPath)
    ) {
      hits.push(relPath);
    }
  }
  assert.deepEqual(hits, []);
});

test('src/server.js/scripts 无 createRequire / require(...) 旧懒加载', () => {
  const files = [
    path.join(root, 'server.ts'),
    ...walk(path.join(root, 'src')),
    ...walk(path.join(root, 'scripts')),
  ];
  const hits: string[] = [];
  for (const file of files) {
    const source = fs.readFileSync(file, 'utf8');
    for (const [index, line] of source.split('\n').entries()) {
      if (/createRequire\b|\brequire\s*\(/.test(line)) {
        hits.push(`${rel(file)}:${index + 1} ${line.trim()}`);
      }
    }
  }
  assert.deepEqual(hits, [], hits.join('\n'));
});

// Phase 5 批 1（D-8 / D-10）：已移除内部兼容项不得回流。
const PHASE5_REMOVED_GATEWAY_WRAPPERS =
  /\b(?:resolveNonChatCandidates|orderCandidates|normalCandidates|isNormalStrategy|NonChatResolveOptions)\b/;

// 路径分段拼接，避免守卫测试自身命中「旧路径零残留」的 grep 断言。
const PHASE5_SETTINGS_SHIM_DIR = ['pages', 'settings', 'ai-billing'].join('/');

test('Phase 5 批 1 守卫：D-10 旧设置页 lazy-code-editor shim 已删除且无残留引用', () => {
  const shimRel = `web/src/${PHASE5_SETTINGS_SHIM_DIR}/lazy-code-editor.tsx`;
  assert.equal(fs.existsSync(path.join(root, shimRel)), false, `${shimRel} 已移除，不得恢复`);
  const shimPattern = new RegExp(PHASE5_SETTINGS_SHIM_DIR + '/lazy-code-editor');
  const relativePattern = new RegExp('from\\s+[\'"]\\./lazy-code-editor[\'"]');
  const aiBillingDir = `web/src/${PHASE5_SETTINGS_SHIM_DIR}/`;
  const webRoot = path.join(root, 'web', 'src');
  const hits: string[] = [];
  const webFiles = walk(webRoot).filter((file) => /\.(ts|tsx)$/.test(file));
  for (const file of webFiles) {
    const relPath = rel(file);
    const source = fs.readFileSync(file, 'utf8');
    if (shimPattern.test(source)) {
      hits.push(`${relPath} 引用旧设置页 shim 路径`);
    }
    if (relPath.startsWith(aiBillingDir) && relativePattern.test(source)) {
      hits.push(
        `${relPath} 相对导入 ./lazy-code-editor（应直连 @/components/common/lazy-code-editor）`,
      );
    }
  }
  assert.deepEqual(hits, [], hits.join('\n'));
});

test('Phase 5 批 1 守卫：D-8 AI 网关 2.6.0 资源列表兼容导出已移除且不得回流', () => {
  for (const file of [
    'src/modules/ai-gateway/routing/candidates.ts',
    'src/modules/ai-gateway/routing/target-candidates.ts',
  ]) {
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    const match = source.match(PHASE5_REMOVED_GATEWAY_WRAPPERS);
    assert.equal(match, null, `${file} 不得恢复 2.6.0 资源列表兼容导出：${match ? match[0] : ''}`);
  }
  // 保留的候选入口仍可被既有调用方与混沌演练允许清单使用。
  assert.match(
    fs.readFileSync(path.join(root, 'src/modules/ai-gateway/routing/candidates.ts'), 'utf8'),
    /export\s*\{[\s\S]*\bbuildChatCandidates\b[\s\S]*\bbuildNonChatCandidates\b/,
  );
});
