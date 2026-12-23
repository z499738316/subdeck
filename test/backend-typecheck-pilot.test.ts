/**
 * 后端 TS-only 类型门禁契约（批次 4b 06-decision-01）：tsconfig、npm 脚本、gate:dev 步骤、
 * 受检范围与 `node:sqlite` 本地声明的必要性。
 *
 * 批次 4b 起 `checkJs:false`：typecheck 只检查已迁移的 `.ts`；未迁移 JS 仍会被
 * `allowJs:true` 作为模块依赖载入 program（`--listFiles` 可见），但不再被类型检查，
 * 也不为传递 JS 补注解。批次 10a/10i/10j 已开后端/scripts/test strict；
 * 批次 10k 起 base 统一 strict 8 项、backend/build `allowJs:false`、CI 禁 JS。
 *
 * 只读仓库文件；末段会实际运行 typecheck:backend（native tsc，约 0.2 秒）与
 * 三次小型探针编译（本地声明不可省略 + checkJs:false 只查 TS 的反证）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { GATE_DEV_STEPS, GATE_TEST_STEPS } from '../scripts/lib/gate-steps.ts';
import { PUBLIC_BASELINE } from '../scripts/check-no-new-js.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const TSC = path.join(ROOT, 'node_modules', '.bin', 'tsc');
// 公开树是独立单提交历史：公开快照根提交是 HEAD 的祖先；私有 main 不含该提交。
// 公开树按 open-source-manifest 排除内部流水线 CLI/测试后，scripts/tools/test 计数相应减少。
const PUBLIC_TREE =
  spawnSync('git', ['merge-base', '--is-ancestor', PUBLIC_BASELINE, 'HEAD'], {
    cwd: ROOT,
    stdio: 'ignore',
  }).status === 0;
// 批次 9c：tools/** 41 个 .ts 全部纳入 typecheck:scripts（program 85），tools .mjs 归零。
const STRICT_FAMILY_KEYS: readonly string[] = [
  'strict',
  'strictNullChecks',
  'strictFunctionTypes',
  'strictBindCallApply',
  'strictPropertyInitialization',
  'noImplicitThis',
  'useUnknownInCatchVariables',
  'noImplicitAny',
];
function assertStrictFamily(
  config: { compilerOptions: Record<string, unknown> },
  label: string,
): void {
  for (const key of STRICT_FAMILY_KEYS)
    assert.equal(config.compilerOptions[key], true, `${label} compilerOptions.${key} 应为 true`);
}
// 批次 10k：strict 家族只在 base 声明（单一事实来源），派生配置不得重复覆盖。
function assertNoStrictOverrides(
  config: { compilerOptions: Record<string, unknown> },
  label: string,
) {
  for (const key of STRICT_FAMILY_KEYS)
    assert.equal(key in config.compilerOptions, false, `${label} 不应重复声明 ${key}`);
}
function assertBaseStrictFamily(): void {
  assertStrictFamily(readJson('tsconfig.base.json'), 'tsconfig.base');
}
// 批次 10k：--showConfig 有效值确认派生配置继承 base strict 家族且 allowJs:false。
function assertEffectiveStrict(rel: string, label: string): void {
  const shown = runTsc(['-p', rel, '--showConfig']);
  assert.equal(shown.status, 0, shown.stderr);
  const options = JSON.parse(shown.stdout).compilerOptions;
  assertStrictFamily({ compilerOptions: options }, label);
  assert.equal(options.allowJs, false, `${label} allowJs 应为 false`);
}

function assertTestTypecheckContract(config: {
  extends?: string;
  compilerOptions: Record<string, unknown>;
  include: string[];
}): void {
  assert.equal(config.extends, './tsconfig.base.json');
  // 批次 10k：test 继承 base strict 家族，不再重复声明；allowJs:false（checkJs 已移除）。
  assertBaseStrictFamily();
  assertNoStrictOverrides(config, 'tsconfig.test');
  assert.equal(config.compilerOptions.allowJs, false, '批次 10j 起 allowJs:false');
  assert.equal('checkJs' in config.compilerOptions, false, '批次 10k 起移除 checkJs');
  assert.equal(config.compilerOptions.noEmit, true);
  assert.ok(config.include.includes('test/**/*.ts'));
}

function assertScriptsStrictConfig(config: { compilerOptions: Record<string, unknown> }): void {
  // 批次 10k：scripts 继承 base strict 家族，不再重复声明；allowJs:false。
  assertBaseStrictFamily();
  assertNoStrictOverrides(config, 'tsconfig.scripts');
  assert.equal(config.compilerOptions.allowJs, false, '批次 10i 起 allowJs:false');
  assert.equal('checkJs' in config.compilerOptions, false, '批次 10k 起移除 checkJs');
}

function assertToolsTypecheckProgram(
  stdout: string,
  scriptsConfig: { include: string[] },
  scriptTsCount: number,
  scriptDiskTsCount: number,
): void {
  assert.ok(scriptsConfig.include.includes('tools/**/*.ts'));
  assert.equal(
    scriptsConfig.include.includes('tools/**/*.mjs'),
    false,
    'tools/**/*.mjs include 已删除',
  );
  const toolFiles = stdout
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith(path.join(ROOT, 'tools') + path.sep));
  const toolTs = toolFiles.filter((line) => line.endsWith('.ts'));
  const toolDisk = fs
    .readdirSync(path.join(ROOT, 'tools'), { recursive: true })
    .map((name) => String(name).split(path.sep).join('/'));
  const toolDiskTs = toolDisk.filter((name) => name.endsWith('.ts'));
  // 公开树按 open-source-manifest 排除内部流水线工具，不能写死私有计数；
  // 通用断言只用磁盘实际数量校验 program 不缩水/不遗漏，私有树另保留冻结计数。
  assert.ok(toolDiskTs.length > 0);
  assert.equal(toolTs.length, toolDiskTs.length, 'tools/**/*.ts program 必须覆盖磁盘文件');
  assert.equal(
    toolFiles.filter((line) => line.endsWith('.mjs')).length,
    0,
    'tools/** 不得再载入 .mjs',
  );
  assert.equal(scriptTsCount, scriptDiskTsCount, 'scripts/**/*.ts program 必须覆盖磁盘文件');
  if (!PUBLIC_TREE) {
    assert.equal(toolTs.length, 41);
    assert.equal(scriptTsCount, 73);
    assert.equal(scriptTsCount + toolTs.length, 114);
  }
  assert.equal(
    toolDisk.filter((name) => name.endsWith('.mjs')).length,
    0,
    '磁盘不得残留 tools .mjs',
  );
  assert.deepEqual(
    toolDisk.filter((name) => /\.(js|cjs)$/.test(name)),
    [],
    'tools/** 不得残留 .js/.cjs',
  );
}

function assertScriptsTypecheckProgram(stdout: string, scriptsConfig: { include: string[] }): void {
  const scriptFiles = stdout
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith(path.join(ROOT, 'scripts') + path.sep));
  const scriptTs = scriptFiles.filter((line) => line.endsWith('.ts'));
  assert.deepEqual(
    scriptFiles.filter((line) => /\.(js|mjs)$/.test(line)),
    [],
    'tsconfig.scripts.json program 不得含 scripts .js/.mjs',
  );
  const scriptDisk = fs
    .readdirSync(path.join(ROOT, 'scripts'), { recursive: true })
    .map((name) => String(name).split(path.sep).join('/'));
  const scriptDiskTs = scriptDisk.filter((name) => name.endsWith('.ts'));
  assert.ok(scriptDiskTs.length > 0);
  assert.equal(scriptTs.length, scriptDiskTs.length, 'scripts/**/*.ts program 必须覆盖磁盘文件');
  assert.deepEqual(
    scriptDisk.filter((name) => /\.(js|mjs|cjs)$/.test(name)),
    [],
    'scripts/** 不得残留 .js/.mjs/.cjs',
  );
  assertToolsTypecheckProgram(stdout, scriptsConfig, scriptTs.length, scriptDiskTs.length);
}

const PILOT_FILES = ['src/shared/net-guard.ts', 'src/shared/safe-target.ts', 'src/shared/csv.ts'];
const SHARED_TOP_LEVEL_FILES = [
  'src/shared/access-context.ts',
  'src/shared/access-log-stats.ts',
  'src/shared/access-path.ts',
  'src/shared/agent-version.ts',
  'src/shared/aggregate-expiry.ts',
  'src/shared/aggregate-node-drop.ts',
  'src/shared/aggregate-provider-key.ts',
  'src/shared/async.ts',
  'src/shared/base62.ts',
  'src/shared/host-token.ts',
  'src/shared/number.ts',
  'src/shared/object.ts',
  'src/shared/opml.ts',
  'src/shared/pat-redact.ts',
  'src/shared/redirect-headers.ts',
  'src/shared/resource-aggregate-links.ts',
  'src/shared/security-headers.ts',
  'src/shared/slug.ts',
  'src/shared/string.ts',
  'src/shared/tar-ustar.ts',
  'src/shared/token-format.ts',
  'src/shared/tool-registry.ts',
  'src/shared/version-redaction-current.ts',
  'src/shared/version-redaction-free.ts',
  'src/shared/version-redaction-merge-text.ts',
  'src/shared/version-redaction-merge.ts',
  'src/shared/version-redaction-scan.ts',
  'src/shared/version-redaction-text.ts',
  'src/shared/version-redaction-url-scan.ts',
  'src/shared/version-redaction-url.ts',
  'src/shared/version-redaction.ts',
  'src/shared/webhook-body.ts',
];
// 批次 3a：src/shared/ai/protocol 18 个文件已迁 .ts 并全部纳入检查。
const SHARED_PROTOCOL_FILES = [
  'src/shared/ai/protocol/catalog-billing.ts',
  'src/shared/ai/protocol/catalog-endpoint-info.ts',
  'src/shared/ai/protocol/catalog-endpoint.ts',
  'src/shared/ai/protocol/catalog-model-info.ts',
  'src/shared/ai/protocol/catalog-model.ts',
  'src/shared/ai/protocol/catalog-url.ts',
  'src/shared/ai/protocol/convert-request-anthropic.ts',
  'src/shared/ai/protocol/convert-request-openai.ts',
  'src/shared/ai/protocol/convert-request.ts',
  'src/shared/ai/protocol/convert-response.ts',
  'src/shared/ai/protocol/index.ts',
  'src/shared/ai/protocol/resave.ts',
  'src/shared/ai/protocol/shared.ts',
  'src/shared/ai/protocol/sse.ts',
  'src/shared/ai/protocol/streams-anthropic-to-openai.ts',
  'src/shared/ai/protocol/streams-openai-to-anthropic.ts',
  'src/shared/ai/protocol/streams.ts',
  'src/shared/ai/protocol/tokens.ts',
];
// 批次 3b：src/shared/ai/holidays 4 个文件已迁 .ts 并全部纳入检查。
const SHARED_HOLIDAY_FILES = [
  'src/shared/ai/holidays/builtin.ts',
  'src/shared/ai/holidays/dates.ts',
  'src/shared/ai/holidays/index.ts',
  'src/shared/ai/holidays/validate.ts',
];
// 批次 3b：src/shared/ai/pricing 9 个文件已迁 .ts 并全部纳入检查。
const SHARED_PRICING_FILES = [
  'src/shared/ai/pricing/cost.ts',
  'src/shared/ai/pricing/evaluate.ts',
  'src/shared/ai/pricing/expression-core.ts',
  'src/shared/ai/pricing/expression.ts',
  'src/shared/ai/pricing/index.ts',
  'src/shared/ai/pricing/lexer.ts',
  'src/shared/ai/pricing/parser.ts',
  'src/shared/ai/pricing/validate.ts',
  'src/shared/ai/pricing/variables.ts',
];
// 批次 3c：src/shared/ai 顶层 6 个文件已迁 .ts 并全部纳入检查。
const SHARED_AI_TOP_LEVEL_FILES = [
  'src/shared/ai/aggregate-targets.ts',
  'src/shared/ai/attribution-codec.ts',
  'src/shared/ai/attribution.ts',
  'src/shared/ai/billable-request.ts',
  'src/shared/ai/budget-config.ts',
  'src/shared/ai/budget-forecast.ts',
  'src/shared/ai/key-budget-state.ts',
  'src/shared/ai/model-pricing.ts',
  'src/shared/ai/models.ts',
];
const SHARED_FILES = [
  ...PILOT_FILES,
  ...SHARED_TOP_LEVEL_FILES,
  ...SHARED_PROTOCOL_FILES,
  ...SHARED_HOLIDAY_FILES,
  ...SHARED_PRICING_FILES,
  ...SHARED_AI_TOP_LEVEL_FILES,
];
const PLATFORM_FILES = [
  'src/platform/db.ts',
  'src/platform/errors.ts',
  'src/platform/database-file.ts',
  'src/platform/crypto.ts',
  'src/platform/backup.ts',
  'src/platform/restore.ts',
  'src/platform/restore-plugins.ts',
  'src/platform/backup-manifest.ts',
  'src/platform/backup-verify.ts',
  'src/platform/backup-verify-files.ts',
  'src/platform/backup-verify-manifest.ts',
  'src/platform/backup-text.ts',
  'src/platform/migrations/runner.ts',
  'src/platform/migrations/sql-guard.ts',
  'src/platform/migrator/plan.ts',
  'src/platform/migrator/mapping.ts',
  'src/platform/migrator/report.ts',
  'src/platform/migrator/preflight.ts',
  'src/platform/migrator/etl.ts',
  'src/platform/migrator/verify.ts',
  'src/platform/migrator/migrator.ts',
];
// 批次 4a：src/modules auth 10 + settings 9 + audit-detail 6 已迁 .ts 并全部纳入检查。
const MODULES_FILES = [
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
// 批次 4b：src/modules/logs 13 + profile 14 已迁 .ts 并全部纳入检查。
const LOGS_FILES = [
  'src/modules/logs/attribution.ts',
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
];
const PROFILE_FILES = [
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
// 批次 4c：src/modules/holidays 14 已迁 .ts 并全部纳入检查（modules 基础域收口）。
const HOLIDAY_FILES = [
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
// 批次 5a：src/modules/b4 21 已迁 .ts 并全部纳入检查。
const B4_FILES = [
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
// 批次 5b：b3b notifications 10 + subscriptions 6 + 顶层 8 已迁 .ts 并全部纳入检查。
// 批次 5c：b3b aggregates 顶层 13 + access-keys 6 + config-build 6 已迁 .ts 并全部纳入检查。
// 批次 5d：aggregates node-stats 12 + normalize 11 + stats 3 + tvbox-index 3 已迁 .ts；
// 至此 b3b/aggregates 递归 54/54 全部 .ts。
// 批次 5e：b3b/resources 顶层 23 已迁 .ts；批次 5f：子目录 ai-config 10 + normalize 6 + versions 6
// 已迁 .ts，b3b 递归 123/123 全部 .ts。
const B3B_FILES = [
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
  'src/modules/b3b/subscriptions/host-input.ts',
  'src/modules/b3b/subscriptions/host-model.ts',
  'src/modules/b3b/subscriptions/host-port.ts',
  'src/modules/b3b/subscriptions/token-queries.ts',
  'src/modules/b3b/crypto.ts',
  'src/modules/b3b/etag.ts',
  'src/modules/b3b/pagination.ts',
  'src/modules/b3b/service.ts',
  'src/modules/b3b/settings.ts',
  'src/modules/b3b/subscription-id.ts',
  'src/modules/b3b/substore-client.ts',
  'src/modules/b3b/text.ts',
  'src/modules/b3b/aggregates/access-keys/auth.ts',
  'src/modules/b3b/aggregates/access-keys/budget.ts',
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
  'src/modules/b3b/aggregates/list-queries.ts',
  'src/modules/b3b/aggregates/repository.ts',
  'src/modules/b3b/aggregates/service-mutations.ts',
  'src/modules/b3b/aggregates/service-profile.ts',
  'src/modules/b3b/aggregates/service.ts',
  'src/modules/b3b/aggregates/versions.ts',
  'src/modules/b3b/aggregates/version-content.ts',
  'src/modules/b3b/aggregates/version-merge.ts',
  'src/modules/b3b/aggregates/version-repository.ts',
  'src/modules/b3b/aggregates/version-restore.ts',
  'src/modules/b3b/aggregates/views.ts',
  // 批次 5d：aggregates node-stats 12 + normalize 11 + stats 3 + tvbox-index 3 已迁 .ts。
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
  // 批次 5e：resources 顶层 23 个 .ts（只读第一层，子目录 22 个 .js 属 5f）。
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
  'src/modules/b3b/resources/sync-reason.ts',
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
  // 批次 5f：resources 子目录 ai-config 10 + normalize 6 + versions 6 已迁 .ts（b3b 123/123）。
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
// 批次 5h：b3c 52 个文件全部 .ts（book-source 14 + subscription 9 + tvbox 17 + ai 4 + check-runs 1 + 顶层 6），b3c 收口。
const B3C_FILES = [
  'src/modules/b3c/ai/models.ts',
  'src/modules/b3c/ai/service.ts',
  'src/modules/b3c/ai/usage-export.ts',
  'src/modules/b3c/ai/usage.ts',
  'src/modules/b3c/ai/usage-keys.ts',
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
  'src/modules/b3c/check-run-view.ts',
  'src/modules/b3c/check-runs/service.ts',
  'src/modules/b3c/hash.ts',
  'src/modules/b3c/ids.ts',
  'src/modules/b3c/repository.ts',
  'src/modules/b3c/safe-url.ts',
  'src/modules/b3c/settings.ts',
  'src/modules/b3c/subscription/directory.ts',
  'src/modules/b3c/subscription/helpers.ts',
  'src/modules/b3c/subscription/item.ts',
  'src/modules/b3c/subscription/notify.ts',
  'src/modules/b3c/subscription/probe.ts',
  'src/modules/b3c/subscription/rows.ts',
  'src/modules/b3c/subscription/run.ts',
  'src/modules/b3c/subscription/service.ts',
  'src/modules/b3c/subscription/views.ts',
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
// 批次 6a：b5a 10 个文件全部 .ts（ai-chat 2 + gateway 8），b5a 收口。
const B5A_FILES = [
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
// 批次 6c：b5b/mcp 递归 47 个文件全部 .ts（顶层 23 由 6b 迁移 + gateway 13 + upstream 11 由 6c 迁移）。
const B5B_FILES = [
  'src/modules/b5b/mcp/admin-service.ts',
  'src/modules/b5b/mcp/aggregation-version-snapshot.ts',
  'src/modules/b5b/mcp/aggregation-version-store.ts',
  'src/modules/b5b/mcp/aggregation-versions.ts',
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
  'src/modules/b5b/mcp/gateway/builtin-runner.ts',
  'src/modules/b5b/mcp/gateway/sse-control.ts',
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
// 批次 6d：b6a 顶层 15 个文件全部 .ts。
const B6A_TOP_LEVEL_FILES = [
  'src/modules/b6a/access-log.ts',
  'src/modules/b6a/cert-notices.ts',
  'src/modules/b6a/expiry-notices.ts',
  'src/modules/b6a/host-alert-dispatch.ts',
  'src/modules/b6a/host-alert-format.ts',
  'src/modules/b6a/host-alerts.ts',
  'src/modules/b6a/host-offline-alerts.ts',
  'src/modules/b6a/lifecycle.ts',
  'src/modules/b6a/maintenance-notify.ts',
  'src/modules/b6a/mcp-patrol.ts',
  'src/modules/b6a/monitor-notify.ts',
  'src/modules/b6a/notifications.ts',
  'src/modules/b6a/notify-delivery-queue.ts',
  'src/modules/b6a/resource-changed.ts',
  'src/modules/b6a/tasks-monitor.ts',
  'src/modules/b6a/tasks-support.ts',
  'src/modules/b6a/tasks.ts',
  'src/modules/b6a/tasks-status-events.ts',
];
// 批次 6e：b6a/public 7 个文件全部 .ts（b6a 递归 22/22，批次 6 收口）。
const B6A_PUBLIC_FILES = [
  'src/modules/b6a/public/access.ts',
  'src/modules/b6a/public/cache.ts',
  'src/modules/b6a/public/content.ts',
  'src/modules/b6a/public/plugin.ts',
  'src/modules/b6a/public/source.ts',
  'src/modules/b6a/public/tvbox-builder.ts',
  'src/modules/b6a/public/util.ts',
];
const B6A_FILES = [...B6A_TOP_LEVEL_FILES, ...B6A_PUBLIC_FILES];
// 批次 10b + 10c：ai-gateway 62 个 .js 全部同路径迁 .ts（收口；62/62 受检）。
const AI_GATEWAY_FILES = [
  'src/modules/ai-gateway/abort-tracker.ts',
  'src/modules/ai-gateway/attribution-model.ts',
  'src/modules/ai-gateway/attribution-trace.ts',
  'src/modules/ai-gateway/attribution-tracker.ts',
  'src/modules/ai-gateway/constants.ts',
  'src/modules/ai-gateway/errors.ts',
  'src/modules/ai-gateway/internal/error-payload.ts',
  'src/modules/ai-gateway/internal/http-primitives.ts',
  'src/modules/ai-gateway/internal/test-probes.ts',
  'src/modules/ai-gateway/internal/upstream-fetch.ts',
  'src/modules/ai-gateway/providers/tts/build-request.ts',
  'src/modules/ai-gateway/providers/tts/collect-stream.ts',
  'src/modules/ai-gateway/providers/tts/collect-volc.ts',
  'src/modules/ai-gateway/providers/tts/collect.ts',
  'src/modules/ai-gateway/b3c-admin/service.ts',
  'src/modules/ai-gateway/core.ts',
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
  'src/modules/ai-gateway/internal/nonchat-candidates.ts',
  'src/modules/ai-gateway/models-view.ts',
  'src/modules/ai-gateway/protocol/metrics.ts',
  'src/modules/ai-gateway/protocol/report-once.ts',
  'src/modules/ai-gateway/protocol/thinking.ts',
  'src/modules/ai-gateway/protocol/validate.ts',
  'src/modules/ai-gateway/providers/audio-duration.ts',
  'src/modules/ai-gateway/providers/nonchat-io.ts',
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
// 批次 10d：ai-assistant 全部 8 个 .js 同路径迁 .ts（收口）。
const AI_ASSISTANT_FILES = [
  'src/modules/ai-assistant/budgets.ts',
  'src/modules/ai-assistant/chat-client.ts',
  'src/modules/ai-assistant/chat.ts',
  'src/modules/ai-assistant/core.ts',
  'src/modules/ai-assistant/legacy.ts',
  'src/modules/ai-assistant/prompt.ts',
  'src/modules/ai-assistant/result.ts',
  'src/modules/ai-assistant/test-service.ts',
];
// 批次 10d 前 21 + 批次 10e 其余 21：ai-tools 递归 42/42 全部迁 .ts（收口）。
const AI_TOOLS_FILES = [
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
// 批次 10e：ai-tools 余下 21 个 .js 已全部迁 .ts（目录收口，0 个 .js）。
const AI_TOOLS_REMAINING_JS: string[] = [];
// 批次 10f：src/modules/backup 18 个 .js 同路径迁 .ts（目录收口，0 个 .js）。
const BACKUP_FILES = [
  'src/modules/backup/constants.ts',
  'src/modules/backup/encryption.ts',
  'src/modules/backup/format.ts',
  'src/modules/backup/fs-ops.ts',
  'src/modules/backup/local-dir.ts',
  'src/modules/backup/notify.ts',
  'src/modules/backup/passphrase.ts',
  'src/modules/backup/pipeline.ts',
  'src/modules/backup/plugin-entries.ts',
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
const BACKUP_REMAINING_JS: string[] = [];
// 批次 10g：src/modules/tvbox 17 个 .js 同路径迁 .ts（目录收口，0 个 .js）。
const TVBOX_FILES = [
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
const TVBOX_REMAINING_JS: string[] = [];
// 批次 10g：src/modules/vm-metrics 9 个 .js 同路径迁 .ts（目录收口，0 个 .js）。
const VM_METRICS_FILES = [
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
const VM_METRICS_REMAINING_JS: string[] = [];
// 批次 10h：monitor-services 9 + legado 6 + notifications 5 + monitor-hosts 5 + rule-formats 1 + proxy 1
// 同路径迁 .ts（7 目录收口 28/28；mcp-server 兜底常量已于 2026-12-22 随发版位点 6 → 5 删除，现为 27）。
const MONITOR_SERVICES_FILES = [
  'src/modules/monitor-services/assertions.ts',
  'src/modules/monitor-services/maintenance.ts',
  'src/modules/monitor-services/probe-http.ts',
  'src/modules/monitor-services/probe-ping.ts',
  'src/modules/monitor-services/probe-tcp.ts',
  'src/modules/monitor-services/public-status-page.ts',
  'src/modules/monitor-services/status-events.ts',
  'src/modules/monitor-services/target-guard.ts',
  'src/modules/monitor-services/validation.ts',
];
const LEGADO_FILES = [
  'src/modules/legado/core/index.ts',
  'src/modules/legado/core/merge.ts',
  'src/modules/legado/core/shared-deps.ts',
  'src/modules/legado/parse/index.ts',
  'src/modules/legado/rules/index.ts',
  'src/modules/legado/rules/merge.ts',
];
const NOTIFICATIONS_FILES = [
  'src/modules/notifications/delivery/deliver.ts',
  'src/modules/notifications/delivery/errors.ts',
  'src/modules/notifications/delivery/request.ts',
  'src/modules/notifications/delivery/smtp.ts',
  'src/modules/notifications/delivery/timing.ts',
];
const MONITOR_HOSTS_FILES = [
  'src/modules/monitor-hosts/install-command.ts',
  'src/modules/monitor-hosts/install-script.ts',
  'src/modules/monitor-hosts/offline-package.ts',
  'src/modules/monitor-hosts/rate-limiter.ts',
  'src/modules/monitor-hosts/validation.ts',
];
const RULE_FORMATS_FILES = ['src/modules/rule-formats/service.ts'];
const PROXY_FILES = ['src/modules/proxy/service.ts'];
// mcp-server 兜底常量已于 2026-12-22 随发版位点 6 → 5 删除（目录已不存在，保持空集合占位）。
const MCP_SERVER_FILES: string[] = [];
const PLUGIN_HOST_FILES = [
  'src/modules/plugin-host/archive-tar.ts',
  'src/modules/plugin-host/archive-zip.ts',
  'src/modules/plugin-host/archive.ts',
  'src/modules/plugin-host/audit.ts',
  'src/modules/plugin-host/config.ts',
  'src/modules/plugin-host/display-name.ts',
  'src/modules/plugin-host/errors.ts',
  'src/modules/plugin-host/git-source.ts',
  'src/modules/plugin-host/host-api-helpers.ts',
  'src/modules/plugin-host/host-api-methods.ts',
  'src/modules/plugin-host/host-api.ts',
  'src/modules/plugin-host/host-data.ts',
  'src/modules/plugin-host/host-subscriptions.ts',
  'src/modules/plugin-host/ipc-child-context.ts',
  'src/modules/plugin-host/ipc-child-lifecycle.ts',
  'src/modules/plugin-host/ipc-child-messages.ts',
  'src/modules/plugin-host/ipc-child-process.ts',
  'src/modules/plugin-host/ipc-child-utils.ts',
  'src/modules/plugin-host/ipc-child.ts',
  'src/modules/plugin-host/kv.ts',
  'src/modules/plugin-host/lifecycle-config.ts',
  'src/modules/plugin-host/lifecycle-util.ts',
  'src/modules/plugin-host/log-format.ts',
  'src/modules/plugin-host/log-manager.ts',
  'src/modules/plugin-host/log-store.ts',
  'src/modules/plugin-host/log-util.ts',
  'src/modules/plugin-host/logging.ts',
  'src/modules/plugin-host/manifest-common.ts',
  'src/modules/plugin-host/manifest-fields.ts',
  'src/modules/plugin-host/manifest-network.ts',
  'src/modules/plugin-host/manifest-semver.ts',
  'src/modules/plugin-host/manifest.ts',
  'src/modules/plugin-host/npm-install.ts',
  'src/modules/plugin-host/outbound-client-request.ts',
  'src/modules/plugin-host/outbound-client.ts',
  'src/modules/plugin-host/package-flow.ts',
  'src/modules/plugin-host/package-preview.ts',
  'src/modules/plugin-host/package-types.ts',
  'src/modules/plugin-host/page-service.ts',
  'src/modules/plugin-host/paths.ts',
  'src/modules/plugin-host/permissions.ts',
  'src/modules/plugin-host/plugin-ui-csp.ts',
  'src/modules/plugin-host/query.ts',
  'src/modules/plugin-host/rollback-flow.ts',
  'src/modules/plugin-host/runner-entry.ts',
  'src/modules/plugin-host/runtime-control.ts',
  'src/modules/plugin-host/runtime-state.ts',
  'src/modules/plugin-host/runtime-supervision.ts',
  'src/modules/plugin-host/runtime.ts',
  'src/modules/plugin-host/service-context.ts',
  'src/modules/plugin-host/service-install.ts',
  'src/modules/plugin-host/service-lifecycle-config.ts',
  'src/modules/plugin-host/service-lifecycle.ts',
  'src/modules/plugin-host/service-upgrade.ts',
  'src/modules/plugin-host/service.ts',
  'src/modules/plugin-host/snapshots.ts',
  'src/modules/plugin-host/store.ts',
  'src/modules/plugin-host/token-store.ts',
  'src/modules/plugin-host/types.ts',
  'src/modules/plugin-host/update-check.ts',
  'src/modules/plugin-host/upgrade-flow.ts',
  'src/modules/plugin-host/upgrade-helpers.ts',
  'src/modules/plugin-host/upgrade-restore.ts',
  'src/modules/plugin-host/ipc-child-streams.ts',
  'src/modules/plugin-host/outbound-stream-body.ts',
  'src/modules/plugin-host/outbound-stream-controller.ts',
  'src/modules/plugin-host/outbound-stream-fetch.ts',
  'src/modules/plugin-host/outbound-stream-request.ts',
  'src/modules/plugin-host/outbound-stream-session.ts',
  'src/modules/plugin-host/plugin-http-limits.ts',
  'src/modules/plugin-host/public-http-body.ts',
  'src/modules/plugin-host/public-http-control-state.ts',
  'src/modules/plugin-host/public-http-controller.ts',
  'src/modules/plugin-host/public-http-errors.ts',
  'src/modules/plugin-host/public-http-headers.ts',
  'src/modules/plugin-host/public-http-parse.ts',
  'src/modules/plugin-host/public-http-session-core.ts',
  'src/modules/plugin-host/public-http-session-response.ts',
  'src/modules/plugin-host/public-http-session.ts',
  'src/modules/plugin-host/public-http-validate.ts',
  'src/modules/plugin-host/runner-common/runner-entry.ts',
  'src/modules/plugin-host/runner-host/runner-entry.ts',
  'src/modules/plugin-host/runner-http/runner-entry.ts',
  'src/modules/plugin-host/runner-outbound/runner-entry.ts',
  'src/modules/plugin-host/stream-frames.ts',
];
const MONITOR_BATCH_FILES = [
  ...MONITOR_SERVICES_FILES,
  ...LEGADO_FILES,
  ...NOTIFICATIONS_FILES,
  ...MONITOR_HOSTS_FILES,
  ...RULE_FORMATS_FILES,
  ...PROXY_FILES,
  ...MCP_SERVER_FILES,
];
const MONITOR_BATCH_REMAINING_JS: string[] = [];
MODULES_FILES.push(
  ...LOGS_FILES,
  ...PROFILE_FILES,
  ...HOLIDAY_FILES,
  ...B4_FILES,
  ...B3B_FILES,
  ...B3C_FILES,
  ...B5A_FILES,
  ...B5B_FILES,
  ...B6A_FILES,
  ...AI_GATEWAY_FILES,
  ...AI_ASSISTANT_FILES,
  ...AI_TOOLS_FILES,
  ...BACKUP_FILES,
  ...TVBOX_FILES,
  ...VM_METRICS_FILES,
  ...MONITOR_BATCH_FILES,
  ...PLUGIN_HOST_FILES,
);
// 批次 7a/7b：src/http/fastify/contracts 50/50 全部迁 .ts（7a 前 25 + 7b 其余 24），目录 0 .js。
// contracts 属 src/http，不并入 MODULES_FILES（modules 现为 531）。
const CONTRACTS_FILES = [
  'src/http/fastify/contracts/access-token-contracts.ts',
  'src/http/fastify/contracts/aggregates-contracts.ts',
  'src/http/fastify/contracts/aggregates-key-schemas.ts',
  'src/http/fastify/contracts/aggregates-routes-contracts.ts',
  'src/http/fastify/contracts/aggregates-schemas.ts',
  'src/http/fastify/contracts/aggregates-version-schemas.ts',
  'src/http/fastify/contracts/ai-sampling-contracts.ts',
  'src/http/fastify/contracts/auth-contracts.ts',
  'src/http/fastify/contracts/b3c-ai-schemas.ts',
  'src/http/fastify/contracts/b3c-book-source-schemas.ts',
  'src/http/fastify/contracts/b3c-check-schemas.ts',
  'src/http/fastify/contracts/b3c-contracts.ts',
  'src/http/fastify/contracts/b3c-subscription-schemas.ts',
  'src/http/fastify/contracts/b3c-tvbox-schemas.ts',
  'src/http/fastify/contracts/b3c-view-common.ts',
  'src/http/fastify/contracts/b3c-view-schemas.ts',
  'src/http/fastify/contracts/b4-common-contracts.ts',
  'src/http/fastify/contracts/b4-hosts-contracts.ts',
  'src/http/fastify/contracts/b4-hosts-routes-contracts.ts',
  'src/http/fastify/contracts/b4-maintenance-contracts.ts',
  'src/http/fastify/contracts/b4-monitors-contracts.ts',
  'src/http/fastify/contracts/b4-status-events-contracts.ts',
  'src/http/fastify/contracts/b4-status-pages-contracts.ts',
  'src/http/fastify/contracts/b5a-ai-chat-contracts.ts',
  'src/http/fastify/contracts/b5b-mcp-base-schemas.ts',
  // 批次 7b：contracts 其余 24 个文件迁 .ts（contracts 收口）。
  'src/http/fastify/contracts/b5b-mcp-common-schemas.ts',
  'src/http/fastify/contracts/b5b-mcp-contracts.ts',
  'src/http/fastify/contracts/b5b-mcp-entity-schemas.ts',
  'src/http/fastify/contracts/b5b-mcp-request-schemas.ts',
  'src/http/fastify/contracts/b5b-mcp-response-schemas.ts',
  'src/http/fastify/contracts/b5b-mcp-routes-registry.ts',
  'src/http/fastify/contracts/b5b-mcp-view-schemas.ts',
  'src/http/fastify/contracts/backup-auto-contracts.ts',
  'src/http/fastify/contracts/common-contracts.ts',
  'src/http/fastify/contracts/holiday-contracts.ts',
  'src/http/fastify/contracts/index.ts',
  'src/http/fastify/contracts/logs-contracts.ts',
  'src/http/fastify/contracts/notifications-contracts.ts',
  'src/http/fastify/contracts/plugin-host-contracts.ts',
  'src/http/fastify/contracts/plugin-host-schema-core.ts',
  'src/http/fastify/contracts/plugin-host-schema-preview.ts',
  'src/http/fastify/contracts/plugin-host-schema-request.ts',
  'src/http/fastify/contracts/plugin-host-schemas.ts',
  'src/http/fastify/contracts/resources-ai-schemas.ts',
  'src/http/fastify/contracts/resources-contracts.ts',
  'src/http/fastify/contracts/resources-routes-contracts.ts',
  'src/http/fastify/contracts/resources-schemas.ts',
  'src/http/fastify/contracts/runtime-params.ts',
  'src/http/fastify/contracts/settings-contracts.ts',
  'src/http/fastify/contracts/subscriptions-contracts.ts',
  'src/http/fastify/contracts/subscriptions-routes-contracts.ts',
  'src/http/fastify/contracts/subscriptions-schemas.ts',
  'src/http/fastify/contracts/traffic-contracts.ts',
  'src/http/fastify/contracts/two-factor-contracts.ts',
];
// 批次 7c：src/http/fastify/routes 前 21 个（文件名排序）迁 .ts；批次 7d：其余 20 个迁 .ts，
// routes 42/42 收口。不并入 MODULES_FILES（modules 现为 370），与 contracts 50 同属 http 114。
const ROUTES_FILES = [
  'src/http/fastify/routes/access-token-routes.ts',
  'src/http/fastify/routes/aggregates-handlers.ts',
  'src/http/fastify/routes/aggregates-key-handlers.ts',
  'src/http/fastify/routes/aggregates-key-routes.ts',
  'src/http/fastify/routes/aggregates-routes.ts',
  'src/http/fastify/routes/ai-sampling-routes.ts',
  'src/http/fastify/routes/audit-helper.ts',
  'src/http/fastify/routes/b3b-helpers.ts',
  'src/http/fastify/routes/b3c-ai-routes.ts',
  'src/http/fastify/routes/b3c-check-runs-routes.ts',
  'src/http/fastify/routes/b3c-check-view-routes.ts',
  'src/http/fastify/routes/b4-external-helpers.ts',
  'src/http/fastify/routes/b4-external-routes.ts',
  'src/http/fastify/routes/b4-hosts-routes.ts',
  'src/http/fastify/routes/b4-maintenance-routes.ts',
  'src/http/fastify/routes/b4-monitors-routes.ts',
  'src/http/fastify/routes/b4-route-utils.ts',
  'src/http/fastify/routes/b4-status-events-routes.ts',
  'src/http/fastify/routes/b4-status-pages-routes.ts',
  'src/http/fastify/routes/b5a-ai-chat-routes.ts',
  'src/http/fastify/routes/b5b-mcp-aggregations-handlers.ts',
  // 批次 7d：routes 其余 20 个文件迁 .ts（routes 42/42 收口）。
  'src/http/fastify/routes/b5b-mcp-aggregations-routes.ts',
  'src/http/fastify/routes/b5b-mcp-route-utils.ts',
  'src/http/fastify/routes/b5b-mcp-routes.ts',
  'src/http/fastify/routes/b5b-mcp-servers-handlers.ts',
  'src/http/fastify/routes/b5b-mcp-servers-routes.ts',
  'src/http/fastify/routes/b5b-mcp-tokens-routes.ts',
  'src/http/fastify/routes/backup-auto-routes.ts',
  'src/http/fastify/routes/holiday-routes.ts',
  'src/http/fastify/routes/logs-routes.ts',
  'src/http/fastify/routes/notifications-routes.ts',
  'src/http/fastify/routes/pat-cookie-only.ts',
  'src/http/fastify/routes/plugin-host-route-handlers.ts',
  'src/http/fastify/routes/plugin-host-route-helpers.ts',
  'src/http/fastify/routes/plugin-host-routes.ts',
  'src/http/fastify/routes/plugin-host-surface-routes.ts',
  'src/http/fastify/routes/resources-ai-routes.ts',
  'src/http/fastify/routes/resources-route-utils.ts',
  'src/http/fastify/routes/resources-routes.ts',
  'src/http/fastify/routes/resources-tvbox-routes.ts',
  'src/http/fastify/routes/resources-version-routes.ts',
  'src/http/fastify/routes/route-helpers.ts',
  'src/http/fastify/routes/settings-routes.ts',
  'src/http/fastify/routes/subscriptions-routes.ts',
  'src/http/fastify/routes/two-factor-routes.ts',
];
// 批次 7d 后 routes 目录 42 文件全部 .ts、0 个 .js（routes 收口）。
const ROUTES_REMAINING_JS: string[] = [];
// 批次 7e：src/http/fastify 顶层 22 个横切模块全部迁 .ts（fastify 顶层收口，0 个 .js）。
// 与 contracts 50、routes 42 同属 http 114，不并入 modules 370。
const FASTIFY_TOP_FILES = [
  'src/http/fastify/access-log.ts',
  'src/http/fastify/auth.ts',
  'src/http/fastify/auth-routes.ts',
  'src/http/fastify/csrf.ts',
  'src/http/fastify/error-details.ts',
  'src/http/fastify/errors.ts',
  'src/http/fastify/external-framework.ts',
  'src/http/fastify/health.ts',
  'src/http/fastify/json-parser.ts',
  'src/http/fastify/pat-audit.ts',
  'src/http/fastify/pat-auth.ts',
  'src/http/fastify/pat-rate-limit.ts',
  'src/http/fastify/query-parser.ts',
  'src/http/fastify/query-semantics.ts',
  'src/http/fastify/rate-limit.ts',
  'src/http/fastify/request-guards.ts',
  'src/http/fastify/request-id.ts',
  'src/http/fastify/route-path.ts',
  'src/http/fastify/security.ts',
  'src/http/fastify/static.ts',
  'src/http/fastify/surface.ts',
  'src/http/fastify/text.ts',
];
const FASTIFY_TOP_REMAINING_JS: string[] = [];
const HTTP_FILES = [...CONTRACTS_FILES, ...ROUTES_FILES, ...FASTIFY_TOP_FILES];
// 批次 7f：infra 12 + composition 8 + entry 1 独立成组（不并入 HTTP 112 或 modules 370）。
const INFRA_FILES = [
  'src/infra/access-log-detail.ts',
  'src/infra/banners.ts',
  'src/infra/bounded-log-queue.ts',
  'src/infra/client-ip.ts',
  'src/infra/config.ts',
  'src/infra/errors.ts',
  'src/infra/logger.ts',
  'src/infra/outbound-http.ts',
  'src/infra/passwords.ts',
  'src/infra/proxy-socket.ts',
  'src/infra/public-url.ts',
  'src/infra/substore-embedded.ts',
];
const COMPOSITION_FILES = [
  'src/composition/b3a-services.ts',
  'src/composition/b3b-services.ts',
  'src/composition/b3c-services.ts',
  'src/composition/b4-services.ts',
  'src/composition/b5a-services.ts',
  'src/composition/b5b-services.ts',
  'src/composition/fastify-app.ts',
  'src/composition/runtime-services.ts',
  'src/composition/plugin-host-notify.ts',
];
const ENTRY_FILES = ['src/entry/fastify-entry.ts'];
const INFRA_COMPOSITION_ENTRY_FILES = [...INFRA_FILES, ...COMPOSITION_FILES, ...ENTRY_FILES];
const INFRA_REMAINING_JS: string[] = [];
const COMPOSITION_REMAINING_JS: string[] = [];
const ENTRY_REMAINING_JS: string[] = [];
// 批次 4b 06-decision-01：checkJs:false 期间未迁移 JS 只作为模块依赖载入 program；
// 批次 10h 最后 28 个 modules（monitor-services 9 + legado 6 + notifications 5 + monitor-hosts 5 +
// rule-formats/proxy/mcp-server 各 1）与 composition 拉入的 monitor-hosts/rate-limiter 全部迁 .ts
// （mcp-server 兜底常量已于 2026-12-22 随发版位点 6 → 5 删除），
// src/** 递归 0 个 .js；批次 10k 起 allowJs:false，传递加载 JS 归零。
const TRANSITIVE_INFRA_JS: string[] = [];
const TRANSITIVE_MODULE_JS: string[] = [];
const TRANSITIVE_HTTP_JS: string[] = [];
const TRANSITIVE_COMPOSITION_JS: string[] = [];
const TRANSITIVE_JS: string[] = [
  ...TRANSITIVE_INFRA_JS,
  ...TRANSITIVE_MODULE_JS,
  ...TRANSITIVE_HTTP_JS,
  ...TRANSITIVE_COMPOSITION_JS,
];
const SERVER_ENTRY_FILE = 'server.ts';
const CHECKED_FILES = [
  SERVER_ENTRY_FILE,
  ...SHARED_FILES,
  ...PLATFORM_FILES,
  ...MODULES_FILES,
  ...HTTP_FILES,
  ...INFRA_COMPOSITION_ENTRY_FILES,
];
const DECLARATION_FILE = 'types/node-sqlite.d.ts';
const VENDOR_DECLARATION_FILE = 'types/vendor-deps.d.ts';
// 批次 0：共享类型层骨架只含类型，纳入后端类型检查。
const TYPE_SKELETON_FILES = [
  'src/types/contracts.ts',
  'src/types/db.ts',
  'src/types/ai.ts',
  'src/types/mcp.ts',
];
// node26-sqlite-semantics 扫描 src/scripts/tools/test 时禁止旧类名字面量；这里同样拆分拼接。
const DATABASE_SYNC = ['Database', 'Sync'].join('');
// src/platform 已全部纳入检查：排除清单保留为空，并配合下方磁盘扫描断言防止新文件被静默漏检。
const EXCLUDED_PLATFORM_FILES: string[] = [];
// 批次 3c：src/shared 62/62 已全部迁 .ts（含 ai 顶层 6 个），排除清单为空并显式断言 0；
// 不得用「ai 整体前缀排除」掩盖覆盖，新增/删除必须同步 62 总数与 include。
const EXCLUDED_SHARED_AI_FILES: string[] = [];
const EXCLUDED_SHARED_AI_FILE_COUNT = EXCLUDED_SHARED_AI_FILES.length;
// 批次 4a：auth 10 + settings 9 + audit-detail 6 全部纳入，排除清单为空并显式断言 0。
const EXCLUDED_MODULE_FILES: string[] = [];
const EXCLUDED_MODULE_FILE_COUNT = EXCLUDED_MODULE_FILES.length;
const listPlatformSourceFiles = () =>
  fs
    .readdirSync(path.join(ROOT, 'src/platform'), { recursive: true })
    .map((entry) => String(entry).split(path.sep).join('/'))
    .filter((rel) => rel.endsWith('.ts'))
    .map((rel) => `src/platform/${rel}`)
    .sort();
const listSharedSourceFiles = () =>
  fs
    .readdirSync(path.join(ROOT, 'src/shared'), { recursive: true })
    .map((entry) => String(entry).split(path.sep).join('/'))
    // 批次 3c 后 src/shared 62/62 全部为 .ts（25 非 ai 顶层 + 18 protocol + 4 holidays
    // + 9 pricing + 6 ai 顶层）；保留 .js 枚举以锁定「递归 0 .js」口径。
    .filter((rel) => rel.endsWith('.js') || rel.endsWith('.ts'))
    .map((rel) => `src/shared/${rel}`)
    .sort();
const listSharedTopLevelFiles = () =>
  listSharedSourceFiles().filter((rel) => !rel.startsWith('src/shared/ai/'));
const listSharedProtocolFiles = () =>
  listSharedSourceFiles().filter((rel) => rel.startsWith('src/shared/ai/protocol/'));
const listSharedHolidayFiles = () =>
  listSharedSourceFiles().filter((rel) => rel.startsWith('src/shared/ai/holidays/'));
const listSharedPricingFiles = () =>
  listSharedSourceFiles().filter((rel) => rel.startsWith('src/shared/ai/pricing/'));
const listSharedAiTopLevelFiles = () =>
  listSharedSourceFiles().filter(
    (rel) =>
      rel.startsWith('src/shared/ai/') &&
      !rel.startsWith('src/shared/ai/protocol/') &&
      !rel.startsWith('src/shared/ai/holidays/') &&
      !rel.startsWith('src/shared/ai/pricing/'),
  );
const listModuleSourceFiles = (dir: string) =>
  fs
    .readdirSync(path.join(ROOT, 'src/modules', dir), { recursive: true })
    .map((entry) => String(entry).split(path.sep).join('/'))
    // 保留 .js 枚举以锁定「递归 0 .js」口径。
    .filter((rel) => rel.endsWith('.js') || rel.endsWith('.ts'))
    .map((rel) => `src/modules/${dir}/${rel}`)
    .sort();
// 批次 5b/5c：b3b 只登记已迁移的 .ts；aggregates 顶层只读第一层，未迁移子目录
// （normalize/stats/node-stats/tvbox-index）与 resources 仍是 .js，不按整目录断言。
function assertB3bAggregateMigratedDirs() {
  // 批次 5d：aggregates 递归 54/54 全部 .ts（顶层 13 + access-keys 6 + config-build 6 +
  // node-stats 12 + normalize 11 + stats 3 + tvbox-index 3），递归 0 个 .js。
  assertTsOnly(listModuleSourceFiles('b3b/aggregates'), 60, 'src/modules/b3b/aggregates');
  const entries = fs.readdirSync(path.join(ROOT, 'src/modules/b3b/aggregates'), {
    withFileTypes: true,
  });
  let ts = 0;
  let js = 0;
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (entry.name.endsWith('.ts')) ts += 1;
    if (entry.name.endsWith('.js')) js += 1;
  }
  assert.equal(ts, 18, 'b3b aggregates 顶层必须恰为 18 个 .ts');
  assert.equal(js, 0, 'b3b aggregates 顶层不得残留 .js');
}

function listB3bAggregateMigratedFiles() {
  return listModuleSourceFiles('b3b/aggregates');
}
// 批次 5f：resources 递归 45/45 全部 .ts（顶层 23 + ai-config 10 + normalize 6 + versions 6）。
const listB3bResourcesTs = () =>
  fs
    .readdirSync(path.join(ROOT, 'src/modules/b3b/resources'), { recursive: true })
    .map((entry) => String(entry).split(path.sep).join('/'))
    .filter((rel) => rel.endsWith('.ts'))
    .map((rel) => `src/modules/b3b/resources/${rel}`)
    .sort();
const listB3bMigratedSourceFiles = () =>
  [
    ...listModuleSourceFiles('b3b/notifications'),
    ...listModuleSourceFiles('b3b/subscriptions'),
    ...fs
      .readdirSync(path.join(ROOT, 'src/modules/b3b'), { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
      .map((entry) => `src/modules/b3b/${entry.name}`),
    ...listB3bAggregateMigratedFiles(),
    ...listB3bResourcesTs(),
  ].sort();
// 批次 5h：b3c 递归 51/51 全部 .ts（b3c 收口，无 .js 例外）。
const listB3cMigratedSourceFiles = () => listModuleSourceFiles('b3c').sort();
// 批次 6a：b5a 递归 10/10 全部 .ts（b5a 收口，无 .js 例外）。
const listB5aMigratedSourceFiles = () => listModuleSourceFiles('b5a').sort();
// 批次 6c：b5b/mcp 递归 47/47 全部 .ts（顶层 23 + gateway 13 + upstream 11）。
const listB5bMigratedFiles = () => listModuleSourceFiles('b5b').sort();
// 批次 6e：b6a 递归 22/22 .ts（顶层 15 + public 7）；分项各自读取，不重复计数。
const listB6aTopLevelFiles = () =>
  fs
    .readdirSync(path.join(ROOT, 'src/modules/b6a'), { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
    .map((entry) => `src/modules/b6a/${entry.name}`)
    .sort();
const listB6aPublicFiles = () =>
  fs
    .readdirSync(path.join(ROOT, 'src/modules/b6a/public'), { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
    .map((entry) => `src/modules/b6a/public/${entry.name}`)
    .sort();
const listB6aMigratedFiles = () => [...listB6aTopLevelFiles(), ...listB6aPublicFiles()].sort();
// 批次 7a：contracts 顶层第一批 25 个 .ts；7b 其余 24 个 .js 仍存在且不在受检集合。
const listContractsTsFiles = () =>
  fs
    .readdirSync(path.join(ROOT, 'src/http/fastify/contracts'), { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
    .map((entry) => `src/http/fastify/contracts/${entry.name}`)
    .sort();
const listContractsJsFiles = () =>
  fs
    .readdirSync(path.join(ROOT, 'src/http/fastify/contracts'), { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.js'))
    .map((entry) => entry.name)
    .sort();
// 批次 7c：routes 目录 21 .ts（本批）+ 20 .js（7d）；分项读取，不得互相掩盖。
const listRoutesTsFiles = () =>
  fs
    .readdirSync(path.join(ROOT, 'src/http/fastify/routes'), { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
    .map((entry) => `src/http/fastify/routes/${entry.name}`)
    .sort();
const listRoutesJsFiles = () =>
  fs
    .readdirSync(path.join(ROOT, 'src/http/fastify/routes'), { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.js'))
    .map((entry) => entry.name)
    .sort();
// 批次 7e：fastify 顶层 22 .ts / 0 .js；分项读取，不得与 contracts 50/routes 42 混算。
const listFastifyTopTsFiles = () =>
  fs
    .readdirSync(path.join(ROOT, 'src/http/fastify'), { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
    .map((entry) => `src/http/fastify/${entry.name}`)
    .sort();
const listFastifyTopJsFiles = () =>
  fs
    .readdirSync(path.join(ROOT, 'src/http/fastify'), { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.js'))
    .map((entry) => entry.name)
    .sort();
// 批次 7f：infra/composition/entry 三目录 .ts/.js 逐目录读取，分项断言不混算。
const listDirTsFiles = (dir: string) =>
  fs
    .readdirSync(path.join(ROOT, dir), { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
    .map((entry) => `${dir}/${entry.name}`)
    .sort();
const listDirJsFiles = (dir: string) =>
  fs
    .readdirSync(path.join(ROOT, dir), { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.js'))
    .map((entry) => entry.name)
    .sort();
const listInfraTsFiles = () => listDirTsFiles('src/infra');
const listInfraJsFiles = () => listDirJsFiles('src/infra');
const listCompositionTsFiles = () => listDirTsFiles('src/composition');
const listCompositionJsFiles = () => listDirJsFiles('src/composition');
const listEntryTsFiles = () => listDirTsFiles('src/entry');
const listEntryJsFiles = () => listDirJsFiles('src/entry');
const listMigratedModuleSourceFiles = () =>
  [
    ...listModuleSourceFiles('auth'),
    ...listModuleSourceFiles('settings'),
    ...listModuleSourceFiles('audit-detail'),
    ...listModuleSourceFiles('logs'),
    ...listModuleSourceFiles('profile'),
    ...listModuleSourceFiles('holidays'),
    ...listModuleSourceFiles('b4'),
    ...listB3bMigratedSourceFiles(),
    ...listB3cMigratedSourceFiles(),
    ...listB5aMigratedSourceFiles(),
    ...listB5bMigratedFiles(),
    ...listB6aMigratedFiles(),
    ...listModuleSourceFiles('backup'),
    ...listModuleSourceFiles('tvbox'),
    ...listModuleSourceFiles('vm-metrics'),
    ...listModuleSourceFiles('monitor-services'),
    ...listModuleSourceFiles('legado'),
    ...listModuleSourceFiles('notifications'),
    ...listModuleSourceFiles('monitor-hosts'),
    ...listModuleSourceFiles('rule-formats'),
    ...listModuleSourceFiles('proxy'),
    ...listModuleSourceFiles('plugin-host'),
  ].sort();
// 批次 10c：ai-gateway 目录独立枚举 .ts/.js（收口后 62 .ts + 0 .js）；
// 不并入 listMigratedModuleSourceFiles（该 helper 被「迁移目录 0 .js」断言复用）。
const listAiGatewayFiles = (ext: string) =>
  fs
    .readdirSync(path.join(ROOT, 'src/modules/ai-gateway'), { recursive: true })
    .map((entry) => String(entry).split(path.sep).join('/'))
    .filter((rel) => rel.endsWith(ext) && !path.basename(rel).startsWith('__probe'))
    .map((rel) => `src/modules/ai-gateway/${rel}`)
    .sort();
const listAiGatewayTsFiles = () => listAiGatewayFiles('.ts');
const listAiGatewayJsFiles = () => listAiGatewayFiles('.js');
// 批次 10d：ai-assistant/ai-tools 目录独立枚举 .ts/.js（ai-assistant 8/.ts 收口；
// ai-tools 21 .ts + 21 .js 部分迁移）；不并入 listMigratedModuleSourceFiles。
const listModuleDirFiles = (dir: string, ext: string) =>
  fs
    .readdirSync(path.join(ROOT, dir), { recursive: true })
    .map((entry) => String(entry).split(path.sep).join('/'))
    .filter((rel) => rel.endsWith(ext) && !path.basename(rel).startsWith('__probe'))
    .map((rel) => `${dir}/${rel}`)
    .sort();
const listAiAssistantTsFiles = () => listModuleDirFiles('src/modules/ai-assistant', '.ts');
const listAiAssistantJsFiles = () => listModuleDirFiles('src/modules/ai-assistant', '.js');
const listAiToolsTsFiles = () => listModuleDirFiles('src/modules/ai-tools', '.ts');
const listAiToolsJsFiles = () => listModuleDirFiles('src/modules/ai-tools', '.js');
const readJson = (rel: string) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
const readText = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const runTsc = (args: string[]) => spawnSync(TSC, args, { cwd: ROOT, encoding: 'utf8' });
const normalize = (file: string) => path.relative(ROOT, file).split(path.sep).join('/');
const assertTsOnly = (files: string[], expected: number, label: string) => {
  assert.equal(files.length, expected, `${label} 必须恰好 ${expected} 个 .ts`);
  assert.equal(
    files.filter((rel) => !rel.endsWith('.ts')).length,
    0,
    `${label} 不得残留 .js 兼容文件/转出口`,
  );
};

// 批次 5f：resources 递归 45/45 .ts、0 .js（顶层 23 + ai-config 10 + normalize 6 + versions 6）。
function assertB3bResourcesMigratedDirs() {
  assert.deepEqual(
    listB3bResourcesTs(),
    [...B3B_FILES].filter((rel) => rel.startsWith('src/modules/b3b/resources/')).sort(),
    'b3b resources 递归 49 个 .ts 必须与受检集合一致',
  );
  assertTsOnly(listB3bResourcesTs(), 49, 'src/modules/b3b/resources');
  const resourceEntries = fs.readdirSync(path.join(ROOT, 'src/modules/b3b/resources'), {
    recursive: true,
  });
  assert.equal(
    resourceEntries.filter((entry) => String(entry).endsWith('.js')).length,
    0,
    'b3b resources 递归不得残留 .js（批次 5f 后全 .ts）',
  );
  const topLevel = fs.readdirSync(path.join(ROOT, 'src/modules/b3b/resources'), {
    withFileTypes: true,
  });
  assert.equal(
    topLevel.filter((entry) => entry.isFile() && entry.name.endsWith('.ts')).length,
    26,
    'b3b resources 顶层必须恰为 26 个 .ts',
  );
  assert.equal(
    topLevel.filter((entry) => entry.isFile() && entry.name.endsWith('.js')).length,
    0,
    'b3b resources 顶层不得残留 .js',
  );
}

// 批次 7a/7b：contracts 顶层 50/50 .ts、0 .js（contracts 收口）；分项断言不得互相掩盖。
function assertContractsCoverage() {
  assert.equal(
    CONTRACTS_FILES.length,
    54,
    'contracts 受检 TS 必须恰为 54（含 L2 5 个契约文件；L1 plugins-contracts 已于 4.26.0 移除）',
  );
  assert.deepEqual(
    [...CONTRACTS_FILES].sort(),
    listContractsTsFiles(),
    'contracts 54 个 .ts 必须与磁盘一致',
  );
  assertContractsMigratedDirs();
}

function assertContractsMigratedDirs() {
  assert.deepEqual(
    listContractsTsFiles(),
    [...CONTRACTS_FILES].sort(),
    'contracts 54 个 .ts 必须与受检集合一致',
  );
  assertTsOnly(listContractsTsFiles(), 54, 'src/http/fastify/contracts');
  const jsFiles = listContractsJsFiles();
  assert.deepEqual(jsFiles, [], 'contracts 目录不得残留 .js（批次 7b 后 49/49 全 .ts）');
  assert.equal(jsFiles.length, 0, 'contracts 目录必须 0 个 .js');
  for (const rel of CONTRACTS_FILES) {
    const oldJs = rel.replace(/\.ts$/, '.js');
    assert.equal(fs.existsSync(path.join(ROOT, oldJs)), false, `${oldJs} 必须不存在（无兼容文件）`);
  }
  assert.equal(listContractsTsFiles().length, 54, 'contracts 目录必须恰为 54 个文件');
}

// 批次 7d：routes 42/42 .ts、0 .js（routes 收口）；41 个旧 .js 均不存在。
function assertRoutesCoverage() {
  assert.equal(
    ROUTES_FILES.length,
    45,
    'routes 受检 TS 必须恰为 45（含 L2 4 个路由文件；L1 plugins-routes 已于 4.26.0 移除）',
  );
  assert.deepEqual(
    [...ROUTES_FILES].sort(),
    listRoutesTsFiles(),
    'routes 46 个 .ts 必须与磁盘一致',
  );
  assertTsOnly(listRoutesTsFiles(), 45, 'src/http/fastify/routes');
  for (const rel of ROUTES_FILES) {
    const oldJs = rel.replace(/\.ts$/, '.js');
    assert.equal(fs.existsSync(path.join(ROOT, oldJs)), false, `${oldJs} 必须不存在（无兼容文件）`);
  }
  const jsFiles = listRoutesJsFiles();
  assert.deepEqual(
    jsFiles,
    [...ROUTES_REMAINING_JS].sort(),
    'routes 目录不得残留 .js（批次 7d 后 41/41 全 .ts）',
  );
  assert.equal(jsFiles.length, 0, 'routes 目录必须 0 个 .js');
  assert.equal(listRoutesTsFiles().length, 45, 'routes 目录必须恰为 45 个 .ts 文件');
  assertFastifyTopCoverage();
  assert.equal(CONTRACTS_FILES.length, 54, 'contracts 受检 TS 必须恰为 54（不从 routes 计数）');
}

// 批次 7e：fastify 顶层 22/22 .ts、0 .js；22 个旧 .js 均不存在；http 114 分项不混算。
function assertFastifyTopCoverage() {
  assert.equal(FASTIFY_TOP_FILES.length, 22, 'fastify 顶层受检 TS 必须恰为 22');
  assert.deepEqual(
    [...FASTIFY_TOP_FILES].sort(),
    listFastifyTopTsFiles(),
    'fastify 顶层 22 个 .ts 必须与磁盘一致',
  );
  assertTsOnly(listFastifyTopTsFiles(), 22, 'src/http/fastify 顶层');
  for (const rel of FASTIFY_TOP_FILES) {
    const oldJs = rel.replace(/\.ts$/, '.js');
    assert.equal(fs.existsSync(path.join(ROOT, oldJs)), false, `${oldJs} 必须不存在（无兼容文件）`);
  }
  assert.deepEqual(
    listFastifyTopJsFiles(),
    [...FASTIFY_TOP_REMAINING_JS].sort(),
    'fastify 顶层不得残留 .js（批次 7e 后 22/22 全 .ts）',
  );
  assert.equal(listFastifyTopJsFiles().length, 0, 'fastify 顶层必须 0 个 .js');
  assert.equal(
    HTTP_FILES.length,
    121,
    'http 受检 TS 必须恰为 121（54 contracts + 45 routes + 22 fastify 顶层）',
  );
  assert.equal(FASTIFY_TOP_FILES.length, 22, 'fastify 顶层不得并入 contracts 55 或 routes 46');
}

// 批次 7f：infra 12 + composition 8 + entry 1 全部 .ts、0 .js；20 个旧 .js 均不存在。
function assertInfraCompositionEntryCoverage() {
  assert.equal(INFRA_FILES.length, 12, 'infra 受检 TS 必须恰为 12');
  assert.equal(COMPOSITION_FILES.length, 9, 'composition 受检 TS 必须恰为 9');
  assert.equal(ENTRY_FILES.length, 1, 'entry 受检 TS 必须恰为 1');
  assert.deepEqual(listInfraTsFiles(), [...INFRA_FILES].sort(), 'infra 12 个 .ts 必须与磁盘一致');
  assert.deepEqual(
    listCompositionTsFiles(),
    [...COMPOSITION_FILES].sort(),
    'composition 9 个 .ts 必须与磁盘一致',
  );
  assert.deepEqual(listEntryTsFiles(), [...ENTRY_FILES].sort(), 'entry 1 个 .ts 必须与磁盘一致');
  assert.deepEqual(listInfraJsFiles(), [...INFRA_REMAINING_JS].sort(), 'infra 不得残留 .js');
  assert.deepEqual(
    listCompositionJsFiles(),
    [...COMPOSITION_REMAINING_JS].sort(),
    'composition 不得残留 .js',
  );
  assert.deepEqual(listEntryJsFiles(), [...ENTRY_REMAINING_JS].sort(), 'entry 不得残留 .js');
  for (const rel of INFRA_COMPOSITION_ENTRY_FILES) {
    const oldJs = rel.replace(/\.ts$/, '.js');
    assert.equal(fs.existsSync(path.join(ROOT, oldJs)), false, `${oldJs} 必须不存在（无兼容文件）`);
  }
  assert.equal(
    INFRA_COMPOSITION_ENTRY_FILES.length,
    22,
    'infra/composition/entry 必须恰为 22（12 + 9 + 1），不得并入 modules 638 或 http 121',
  );
}

// 批次 10c：ai-gateway 62/62 收口（62 受检 .ts + 0 .js；62 个旧 .js 全部不存在）。
function assertAiGatewayMigrationClosed() {
  assert.equal(AI_GATEWAY_FILES.length, 65, 'ai-gateway 必须收口为 65 个受检 .ts');
  assert.deepEqual(
    listAiGatewayTsFiles(),
    [...AI_GATEWAY_FILES].sort(),
    'ai-gateway 65 个受检 .ts 必须与磁盘一致',
  );
  assert.deepEqual(listAiGatewayJsFiles(), [], 'ai-gateway 目录不得残留 .js（批次 10c 收口）');
  for (const rel of AI_GATEWAY_FILES) {
    const oldJs = rel.replace(/\.ts$/, '.js');
    assert.equal(
      fs.existsSync(path.join(ROOT, oldJs)),
      false,
      `${oldJs} 必须不存在（无 .js 兼容副本）`,
    );
  }
}

// 批次 10d/10e：ai-assistant 8/8 收口；ai-tools 42/42 收口（42 受检 .ts + 0 .js）。
function assertAiToolsAssistantMigrationState() {
  assert.equal(AI_ASSISTANT_FILES.length, 8, 'ai-assistant 受检 TS 必须恰为 8（批次 10d）');
  assert.equal(AI_TOOLS_FILES.length, 42, 'ai-tools 受检 TS 必须恰为 42（批次 10e 收口）');
  assert.deepEqual(
    listAiAssistantTsFiles(),
    [...AI_ASSISTANT_FILES].sort(),
    'ai-assistant 8 个受检 .ts 必须与磁盘一致（批次 10d）',
  );
  assert.deepEqual(listAiAssistantJsFiles(), [], 'ai-assistant 目录不得残留 .js（批次 10d 收口）');
  assert.deepEqual(
    listAiToolsTsFiles(),
    [...AI_TOOLS_FILES].sort(),
    'ai-tools 42 个受检 .ts 必须与磁盘一致（批次 10e 收口）',
  );
  assert.deepEqual(
    listAiToolsJsFiles(),
    [...AI_TOOLS_REMAINING_JS].sort(),
    'ai-tools 目录不得残留 .js（批次 10e 收口，余量清单为空）',
  );
  assert.equal(AI_TOOLS_REMAINING_JS.length, 0, 'ai-tools 余量 .js 清单必须为空（批次 10e）');
  for (const rel of [...AI_ASSISTANT_FILES, ...AI_TOOLS_FILES]) {
    const oldJs = rel.replace(/\.ts$/, '.js');
    assert.equal(
      fs.existsSync(path.join(ROOT, oldJs)),
      false,
      `${oldJs} 必须不存在（无 .js 兼容副本）`,
    );
  }
}

// 批次 10f：backup 18/18 收口（18 受检 .ts + 0 .js）；18 个旧 .js 不存在。
function assertBackupMigrationState() {
  assert.equal(BACKUP_FILES.length, 19, 'backup 受检 TS 必须恰为 19（含 L2 插件备份条目）');
  assert.deepEqual(
    listModuleSourceFiles('backup').filter((rel) => rel.endsWith('.ts')),
    [...BACKUP_FILES].sort(),
    'backup 19 个受检 .ts 必须与磁盘一致（批次 10f 收口）',
  );
  assert.deepEqual(
    listModuleSourceFiles('backup').filter((rel) => rel.endsWith('.js')),
    [...BACKUP_REMAINING_JS].sort(),
    'backup 目录不得残留 .js（批次 10f 收口，余量清单为空）',
  );
  assert.equal(BACKUP_REMAINING_JS.length, 0, 'backup 余量 .js 清单必须为空（批次 10f）');
  for (const rel of BACKUP_FILES) {
    const oldJs = rel.replace(/\.ts$/, '.js');
    assert.equal(
      fs.existsSync(path.join(ROOT, oldJs)),
      false,
      `${oldJs} 必须不存在（无 .js 兼容副本）`,
    );
  }
}

// 批次 10g：tvbox 17/17 + vm-metrics 9/9 收口（26 受检 .ts + 0 .js）；26 个旧 .js 不存在。
function assertTvboxVmMigrationState() {
  assert.equal(TVBOX_FILES.length, 17, 'tvbox 受检 TS 必须恰为 17（批次 10g 收口）');
  assert.equal(VM_METRICS_FILES.length, 9, 'vm-metrics 受检 TS 必须恰为 9（批次 10g 收口）');
  assert.deepEqual(
    listModuleSourceFiles('tvbox').filter((rel) => rel.endsWith('.ts')),
    [...TVBOX_FILES].sort(),
    'tvbox 17 个受检 .ts 必须与磁盘一致（批次 10g 收口）',
  );
  assert.deepEqual(
    listModuleSourceFiles('tvbox').filter((rel) => rel.endsWith('.js')),
    [...TVBOX_REMAINING_JS].sort(),
    'tvbox 目录不得残留 .js（批次 10g 收口，余量清单为空）',
  );
  assert.deepEqual(
    listModuleSourceFiles('vm-metrics').filter((rel) => rel.endsWith('.ts')),
    [...VM_METRICS_FILES].sort(),
    'vm-metrics 9 个受检 .ts 必须与磁盘一致（批次 10g 收口）',
  );
  assert.deepEqual(
    listModuleSourceFiles('vm-metrics').filter((rel) => rel.endsWith('.js')),
    [...VM_METRICS_REMAINING_JS].sort(),
    'vm-metrics 目录不得残留 .js（批次 10g 收口，余量清单为空）',
  );
  for (const rel of [...TVBOX_FILES, ...VM_METRICS_FILES]) {
    const oldJs = rel.replace(/\.ts$/, '.js');
    assert.equal(
      fs.existsSync(path.join(ROOT, oldJs)),
      false,
      `${oldJs} 必须不存在（无 .js 兼容副本）`,
    );
  }
}

// 批次 10h：monitor-services 9 + legado 6 + notifications 5 + monitor-hosts 5 + rule-formats/proxy/mcp-server 各 1
// 共 28/28 收口（28 受检 .ts + 0 .js）；28 个旧 .js 不存在。
// 2026-12-22（4.30 体检批 2）：mcp-server 兜底常量随发版位点 6 → 5 删除，批次 10h 集合现为 27。
function assertMonitorBatchMigrationState() {
  assert.equal(
    MONITOR_BATCH_FILES.length,
    27,
    '批次 10h 集合必须恰为 27（mcp-server 兜底常量已删除）',
  );
  for (const [dir, expected] of [
    ['monitor-services', 9],
    ['legado', 6],
    ['notifications', 5],
    ['monitor-hosts', 5],
    ['rule-formats', 1],
    ['proxy', 1],
  ] as Array<[string, number]>) {
    assertTsOnly(listModuleSourceFiles(dir), expected, `src/modules/${dir}`);
  }
  for (const rel of MONITOR_BATCH_FILES) {
    const oldJs = rel.replace(/\.ts$/, '.js');
    assert.equal(
      fs.existsSync(path.join(ROOT, oldJs)),
      false,
      `${oldJs} 必须不存在（无 .js 兼容副本）`,
    );
  }
  assert.deepEqual(MONITOR_BATCH_REMAINING_JS, [], '批次 10h 余量 .js 清单必须为空');
}

// 受检计数冻结：各域文件数单列，测试体保持 ≤60 行（check-size）。
function assertModuleFileCounts() {
  assert.equal(AI_GATEWAY_FILES.length, 65, 'ai-gateway 受检 TS 必须恰为 65');
  assert.equal(AI_ASSISTANT_FILES.length, 8, 'ai-assistant 受检 TS 必须恰为 8（批次 10d：收口）');
  assert.equal(AI_TOOLS_FILES.length, 42, 'ai-tools 受检 TS 必须恰为 42（批次 10e：收口）');
  assert.equal(BACKUP_FILES.length, 19, 'backup 受检 TS 必须恰为 19（含 L2 插件备份条目）');
  assert.equal(TVBOX_FILES.length, 17, 'tvbox 受检 TS 必须恰为 17（批次 10g：收口）');
  assert.equal(VM_METRICS_FILES.length, 9, 'vm-metrics 受检 TS 必须恰为 9（批次 10g：收口）');
  assert.equal(
    MONITOR_SERVICES_FILES.length,
    9,
    'monitor-services 受检 TS 必须恰为 9（批次 10h：收口）',
  );
  assert.equal(LEGADO_FILES.length, 6, 'legado 受检 TS 必须恰为 6（批次 10h：收口）');
  assert.equal(NOTIFICATIONS_FILES.length, 5, 'notifications 受检 TS 必须恰为 5（批次 10h：收口）');
  assert.equal(MONITOR_HOSTS_FILES.length, 5, 'monitor-hosts 受检 TS 必须恰为 5（批次 10h：收口）');
  assert.equal(RULE_FORMATS_FILES.length, 1, 'rule-formats 受检 TS 必须恰为 1（批次 10h：收口）');
  assert.equal(PROXY_FILES.length, 1, 'proxy 受检 TS 必须恰为 1（批次 10h：收口）');
  assert.equal(
    MCP_SERVER_FILES.length,
    0,
    'mcp-server 受检 TS 必须恰为 0（兜底常量已于 2026-12-22 随发版位点 6 → 5 删除）',
  );
  assert.equal(PLUGIN_HOST_FILES.length, 85, 'plugin-host 受检 TS 必须恰为 85');
  assert.deepEqual(
    listModuleSourceFiles('plugin-host'),
    [...PLUGIN_HOST_FILES].sort(),
    'plugin-host 85 个 .ts 必须与磁盘一致',
  );
  assert.equal(LOGS_FILES.length, 14, 'logs 受检 TS 必须恰为 14');
  assert.equal(PROFILE_FILES.length, 14, 'profile 受检 TS 必须恰为 14');
  assert.equal(HOLIDAY_FILES.length, 14, 'holidays 受检 TS 必须恰为 14');
  assert.equal(B4_FILES.length, 21, 'b4 受检 TS 必须恰为 21');
  assert.equal(
    B3B_FILES.length,
    138,
    'b3b 受检 TS 必须恰为 138（notifications 10 + subscriptions 10 + 顶层 8 + aggregates 60 + resources 49）',
  );
  assert.equal(
    B3C_FILES.length,
    53,
    'b3c 受检 TS 必须恰为 53（book-source 15 + subscription 9 + tvbox 17 + ai 5 + check-runs 1 + 顶层 6）',
  );
  assert.equal(B5A_FILES.length, 10, 'b5a 受检 TS 必须恰为 10（ai-chat 2 + gateway 8）');
  assert.equal(
    B5B_FILES.length,
    52,
    'b5b/mcp 递归受检 TS 必须恰为 52（顶层 26 + gateway 15 + upstream 11）',
  );
  assert.equal(
    B6A_FILES.length,
    25,
    'b6a 受检 TS 必须恰为 25（B 批 2/3 新增 notify-delivery-queue.ts；4.30 体检批 1 新增 tasks-status-events.ts）',
  );
}

// 批次 5h：b3c 递归 51/51 全部 .ts、0 .js（book-source 14 + subscription 9 + tvbox 17 + ai 4
// + check-runs 1 + 顶层 6），b3c 收口。
function assertB3cMigratedDirs() {
  assert.deepEqual(
    listB3cMigratedSourceFiles(),
    [...B3C_FILES].sort(),
    'b3c 53 个 .ts 必须与受检集合一致',
  );
  assertTsOnly(listModuleSourceFiles('b3c'), 53, 'src/modules/b3c');
  const b3cEntries = fs.readdirSync(path.join(ROOT, 'src/modules/b3c'), { recursive: true });
  assert.equal(
    b3cEntries.filter((entry) => String(entry).endsWith('.js')).length,
    0,
    'b3c 递归不得残留 .js（批次 5h 后全 .ts）',
  );
}

// 批次 6a：b5a 递归 10/10 全部 .ts、0 .js（ai-chat 2 + gateway 8），b5a 收口。
function assertB5aMigratedDirs() {
  assert.deepEqual(
    listB5aMigratedSourceFiles(),
    [...B5A_FILES].sort(),
    'b5a 10 个 .ts 必须与受检集合一致',
  );
  assertTsOnly(listModuleSourceFiles('b5a'), 10, 'src/modules/b5a');
  const b5aEntries = fs.readdirSync(path.join(ROOT, 'src/modules/b5a'), { recursive: true });
  assert.equal(
    b5aEntries.filter((entry) => String(entry).endsWith('.js')).length,
    0,
    'b5a 递归不得残留 .js（批次 6a 后全 .ts）',
  );
}

// 批次 6c：b5b/mcp 递归 47/47 全部 .ts、0 .js（顶层 23 + gateway 13 + upstream 11）。
function assertB5bMigratedDirs() {
  assert.deepEqual(
    listB5bMigratedFiles(),
    [...B5B_FILES].sort(),
    'b5b/mcp 递归 52 个 .ts 必须与受检集合一致',
  );
  assertTsOnly(listB5bMigratedFiles(), 52, 'src/modules/b5b/mcp');
  const topLevel = fs.readdirSync(path.join(ROOT, 'src/modules/b5b/mcp'), { withFileTypes: true });
  assert.equal(
    topLevel.filter((entry) => entry.isFile() && entry.name.endsWith('.ts')).length,
    26,
    'b5b/mcp 顶层必须恰为 26 个 .ts',
  );
  assert.equal(
    topLevel.filter((entry) => entry.isFile() && entry.name.endsWith('.js')).length,
    0,
    'b5b/mcp 顶层不得残留 .js（批次 6b 后全 .ts）',
  );
  for (const [dir, expectedTs] of [
    ['gateway', 15],
    ['upstream', 11],
  ] as const) {
    const files = fs.readdirSync(path.join(ROOT, 'src/modules/b5b/mcp', dir), {
      withFileTypes: true,
    });
    assert.equal(
      files.filter((entry) => entry.isFile() && entry.name.endsWith('.ts')).length,
      expectedTs,
      `b5b/mcp/${dir} 必须恰为 ${expectedTs} 个 .ts（批次 6c 后全 .ts）`,
    );
    assert.equal(
      files.filter((entry) => entry.isFile() && entry.name.endsWith('.js')).length,
      0,
      `b5b/mcp/${dir} 不得残留 .js（批次 6c 后全 .ts）`,
    );
  }
  const recursive = fs.readdirSync(path.join(ROOT, 'src/modules/b5b/mcp'), { recursive: true });
  assert.equal(
    recursive.filter((entry) => String(entry).endsWith('.js')).length,
    0,
    'b5b/mcp 递归不得残留 .js（批次 6c 后 49/49 全 .ts）',
  );
}

// 批次 6e：b6a 顶层 15/15 + public 7/7，递归 22/22 .ts、0 .js；分项断言不得互相掩盖。
function assertB6aMigratedDirs() {
  assert.deepEqual(
    listB6aTopLevelFiles(),
    [...B6A_TOP_LEVEL_FILES].sort(),
    'b6a 顶层 18 个 .ts 必须与受检集合一致',
  );
  assertTsOnly(listB6aTopLevelFiles(), 18, 'src/modules/b6a 顶层');
  assert.deepEqual(
    listB6aPublicFiles(),
    [...B6A_PUBLIC_FILES].sort(),
    'b6a/public 7 个 .ts 必须与受检集合一致',
  );
  assertTsOnly(listB6aPublicFiles(), 7, 'src/modules/b6a/public');
  assert.deepEqual(
    listB6aMigratedFiles(),
    [...B6A_FILES].sort(),
    'b6a 递归 25 个 .ts 必须与受检集合一致（顶层 18 + public 7）',
  );
  assertTsOnly(listB6aMigratedFiles(), 25, 'src/modules/b6a 递归');
  const recursive = fs.readdirSync(path.join(ROOT, 'src/modules/b6a'), { recursive: true });
  assert.equal(
    recursive.filter((entry) => String(entry).endsWith('.js')).length,
    0,
    'b6a 递归不得残留 .js（批次 6e 后全 .ts）',
  );
  const topLevel = fs.readdirSync(path.join(ROOT, 'src/modules/b6a'), { withFileTypes: true });
  assert.equal(
    topLevel.filter((entry) => entry.isFile() && entry.name.endsWith('.js')).length,
    0,
    'b6a 顶层不得残留 .js（批次 6d 后全 .ts）',
  );
}

test('GATE_DEV_STEPS：typecheck:backend 为非条件步骤，位于 contract:check 与 build:web 之间', () => {
  const matched = GATE_DEV_STEPS.filter((item) => item.name === 'typecheck:backend');
  assert.equal(matched.length, 1, 'gate:dev 应恰好包含一个 typecheck:backend');
  const [step] = matched;
  assert.deepEqual([step.cmd, ...step.args], ['npm', 'run', 'typecheck:backend']);
  assert.equal(step.when, undefined, 'typecheck:backend 不是条件步骤');
  const names = GATE_DEV_STEPS.map((item) => item.name);
  assert.ok(names.indexOf('typecheck:backend') > names.indexOf('contract:check'));
  assert.ok(names.indexOf('typecheck:backend') < names.indexOf('build:web'));
  // 批次 8a：typecheck:test 紧随 typecheck:backend，先于 build:web；gate:test 无独立步骤。
  const testTypecheck = GATE_DEV_STEPS.filter((item) => item.name === 'typecheck:test');
  assert.equal(testTypecheck.length, 1, 'gate:dev 应恰好包含一个 typecheck:test');
  assert.deepEqual(
    [testTypecheck[0].cmd, ...testTypecheck[0].args],
    ['npm', 'run', 'typecheck:test'],
  );
  assert.equal(testTypecheck[0].when, undefined, 'typecheck:test 不是条件步骤');
  assert.ok(names.indexOf('typecheck:test') > names.indexOf('typecheck:backend'));
  assert.ok(names.indexOf('typecheck:test') < names.indexOf('build:web'));
  // 批次 9a：typecheck:scripts 紧随 typecheck:test，先于 build:web；gate:test 无独立步骤。
  const scriptsTypecheck = GATE_DEV_STEPS.filter((item) => item.name === 'typecheck:scripts');
  assert.equal(scriptsTypecheck.length, 1, 'gate:dev 应恰好包含一个 typecheck:scripts');
  assert.deepEqual(
    [scriptsTypecheck[0].cmd, ...scriptsTypecheck[0].args],
    ['npm', 'run', 'typecheck:scripts'],
  );
  assert.equal(scriptsTypecheck[0].when, undefined, 'typecheck:scripts 不是条件步骤');
  assert.ok(names.indexOf('typecheck:scripts') > names.indexOf('typecheck:test'));
  assert.ok(names.indexOf('typecheck:scripts') < names.indexOf('build:web'));
  assert.equal(GATE_DEV_STEPS.length, 14, 'gate:dev 批次 9a 起为 14 步');
  assert.equal(
    GATE_TEST_STEPS.some(
      (item) => item.name === 'typecheck:test' || item.name === 'typecheck:scripts',
    ),
    false,
    'gate:test 不新增独立 typecheck:test/typecheck:scripts 步骤',
  );
});

test('package.json：typecheck:backend 指向独立入口，typecheck 仍只查 web', () => {
  const pkg = readJson('package.json');
  assert.equal(pkg.scripts['typecheck:backend'], 'node --no-warnings scripts/typecheck-backend.ts');
  assert.equal(pkg.scripts.typecheck, 'node --no-warnings scripts/typecheck-web.ts');
  assert.ok(fs.existsSync(path.join(ROOT, 'scripts/typecheck-backend.ts')));
  // 批次 8a：typecheck:test 独立入口，固定本地 tsc 7.0.2 并检查 tsconfig.test.json。
  assert.equal(pkg.scripts['typecheck:test'], 'node --no-warnings scripts/typecheck-test.ts');
  assert.ok(fs.existsSync(path.join(ROOT, 'scripts/typecheck-test.ts')));
  const script = readText('scripts/typecheck-test.ts');
  assert.match(script, /tsconfig\.test\.json/);
  assert.match(script, /7\.0\.2/);
  const testConfig = readJson('tsconfig.test.json');
  assertTestTypecheckContract(testConfig);
  assertEffectiveStrict('tsconfig.test.json', 'tsconfig.test 有效配置');
  // 批次 9a/9c：program 含 scripts 44 + tools 41 个 .ts；tools .mjs 归零。
  assert.equal(pkg.scripts['typecheck:scripts'], 'tsc -p tsconfig.scripts.json --noEmit');
  const scriptsConfig = readJson('tsconfig.scripts.json');
  assert.equal(scriptsConfig.extends, './tsconfig.base.json');
  assert.equal(scriptsConfig.compilerOptions.noEmit, true);
  assert.equal(scriptsConfig.compilerOptions.allowImportingTsExtensions, true);
  assertScriptsStrictConfig(scriptsConfig);
  assertEffectiveStrict('tsconfig.scripts.json', 'tsconfig.scripts 有效配置');
  assert.ok(scriptsConfig.include.includes('scripts/**/*.ts'));
  assert.ok(!scriptsConfig.include.includes('scripts/**/*.js'));
  assert.ok(!scriptsConfig.include.includes('scripts/**/*.mjs'));
  const scriptsList = spawnSync(TSC, ['-p', 'tsconfig.scripts.json', '--noEmit', '--listFiles'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  assert.equal(scriptsList.status, 0, scriptsList.stderr);
  assertScriptsTypecheckProgram(scriptsList.stdout, scriptsConfig);
});

test('tsconfig.backend.json：extends base，选项冻结、include = 根入口 server.ts + 75 shared TS + 21 platform TS + 638 modules TS + 121 http TS + 22 infra/composition/entry TS + 本地声明 + src/types 骨架 = 884', () => {
  const raw = readJson('tsconfig.backend.json');
  assert.equal(raw.extends, './tsconfig.base.json', '后端配置必须继承 tsconfig.base.json');
  const shown = runTsc(['-p', 'tsconfig.backend.json', '--showConfig']);
  assert.equal(shown.status, 0, shown.stderr);
  const options = JSON.parse(shown.stdout).compilerOptions;
  assert.equal(options.allowJs, false, '批次 10k 起 backend allowJs:false');
  // 批次 10k：allowJs:false 下 checkJs 无意义并已从配置移除（有效配置仅剩默认值）。
  assert.equal('checkJs' in raw.compilerOptions, false, '批次 10k 起移除 checkJs');
  assert.equal(options.noEmit, true);
  assert.equal(options.skipLibCheck, true);
  // 批次 10k：strict 家族统一由 base 提供（单一事实来源），backend 不再重复覆盖。
  assertBaseStrictFamily();
  assertNoStrictOverrides(raw, 'tsconfig.backend');
  assertStrictFamily({ compilerOptions: options }, 'tsconfig.backend 有效配置');
  assert.equal(options.module, 'nodenext');
  assert.equal(options.moduleResolution, 'nodenext');
  assert.equal(options.target, 'es2022');
  assert.equal(options.verbatimModuleSyntax, true);
  assert.deepEqual(options.types, ['node']);
  assert.deepEqual(
    [...raw.include].sort(),
    [...CHECKED_FILES, DECLARATION_FILE, VENDOR_DECLARATION_FILE, ...TYPE_SKELETON_FILES].sort(),
  );
  assert.equal(
    raw.include.length,
    884,
    'include 必须恰为 884 = 878 受检 TS（根入口 server.ts + 75 shared + 21 platform + 638 modules + 121 http = 54 contracts + 45 routes + 22 fastify 顶层 + 22 infra/composition/entry = 12 + 9 + 1）+ 4 src/types + 2 本地声明（node-sqlite + vendor-deps）',
  );
});

test('受检计数冻结：878 受检 TS = 根入口 server.ts + 75 shared + 21 platform + 638 modules + 121 http（54 contracts + 45 routes + 22 fastify 顶层）+ 22 infra/composition/entry（12 + 9 + 1）；logs/profile/holidays/b4/b3b/b3c/b5a/b5b/b6a/ai-gateway/ai-assistant/ai-tools/backup/tvbox/vm-metrics/monitor-services/legado/notifications/monitor-hosts/rule-formats/proxy/plugin-host 全在集合（L1 plugins 已于 4.26.0 移除；mcp-server 兜底常量已于 2026-12-22 删除）；0 个传递 JS', () => {
  const raw = readJson('tsconfig.backend.json');
  assert.equal(
    CHECKED_FILES.length,
    878,
    '受检 TS 必须恰为 878（根入口 server.ts + 75 + 21 + 638 + 121 + 22 = 54 contracts + 45 routes + 22 fastify 顶层 + 12 infra + 9 composition + 1 entry）',
  );
  assert.equal(
    MODULES_FILES.length,
    638,
    'modules 受检 TS 必须恰为 638（含 plugin-host 85；L1 plugins 17 个已于 4.26.0 移除，新增 b3b/resources/sync-reason.ts 与 plugin-host/display-name.ts；mcp-server 兜底常量已于 2026-12-22 随发版位点 6 → 5 删除）',
  );
  assertModuleFileCounts();
  assertContractsCoverage();
  assertRoutesCoverage();
  assertInfraCompositionEntryCoverage();
  assert.equal(ROUTES_FILES.length, 45, 'routes 受检 TS 必须恰为 45（不并入 modules）');
  assert.deepEqual(EXCLUDED_MODULE_FILES, [], 'modules 已全部纳入检查，排除清单必须为空');
  assert.equal(EXCLUDED_MODULE_FILE_COUNT, 0, 'modules 排除数必须为 0');
  assert.deepEqual(
    [...MODULES_FILES].sort(),
    [
      ...listMigratedModuleSourceFiles(),
      ...listAiGatewayTsFiles(),
      ...listAiAssistantTsFiles(),
      ...listAiToolsTsFiles(),
    ]
      .filter((rel) => !rel.startsWith('__probe'))
      .sort(),
    `src/modules 迁移目录下全部 .ts 必须在受检集合内，当前为 ${MODULES_FILES.length} 个`,
  );
  for (const rel of TRANSITIVE_JS) {
    assert.equal(raw.include.includes(rel), false, `${rel} 是传递依赖，不得加入 include`);
    assert.equal(rel.endsWith('.js'), true, `${rel} 必须是未迁移 JS`);
  }
  assert.equal(
    TRANSITIVE_JS.length,
    0,
    '传递 JS 闭包必须恰为 0（批次 10h 迁出最后 28 个 modules；src/** 递归 0 .js）',
  );
  for (const rel of PILOT_FILES) {
    assert.ok(raw.include.includes(rel), `试点文件 ${rel} 必须仍在检查范围内`);
  }
  assert.deepEqual(EXCLUDED_PLATFORM_FILES, [], 'platform 已全部纳入检查，排除清单必须为空');
  assert.deepEqual(
    [...PLATFORM_FILES].sort(),
    listPlatformSourceFiles(),
    `src/platform 下全部 TS 文件必须在受检集合内，当前为 ${PLATFORM_FILES.length} 个`,
  );
});

test('src/shared 范围冻结：75 个 .ts 全部纳入（35 顶层 + 18 protocol + 4 holidays + 9 pricing + 9 ai 顶层），排除 0 个 ai .js', () => {
  const config = readJson('tsconfig.backend.json');
  assert.equal(
    SHARED_FILES.length,
    75,
    'src/shared 已纳入 75 个 .ts（35 顶层 + 18 protocol + 4 holidays + 9 pricing + 9 ai 顶层）',
  );
  assert.equal(
    EXCLUDED_SHARED_AI_FILE_COUNT,
    0,
    'src/shared/ai 不得再排除任何 .js（批次 3c 后 62/62 全部为 .ts）',
  );
  assert.deepEqual(EXCLUDED_SHARED_AI_FILES, [], 'ai 排除清单必须为空');
  assert.deepEqual(
    [...SHARED_FILES].sort(),
    [
      ...listSharedTopLevelFiles(),
      ...listSharedProtocolFiles(),
      ...listSharedHolidayFiles(),
      ...listSharedPricingFiles(),
      ...listSharedAiTopLevelFiles(),
    ].sort(),
    'src/shared 已纳入的 75 个 TS 必须与磁盘一致（35 顶层 + 18 protocol + 4 holidays + 9 pricing + 9 ai 顶层）',
  );
  for (const rel of SHARED_FILES) {
    assert.ok(config.include.includes(rel), `${rel} 必须在 include 内`);
  }
  assert.equal(
    listSharedSourceFiles().length,
    SHARED_FILES.length + EXCLUDED_SHARED_AI_FILE_COUNT,
    'src/shared 源文件必须等于「已纳入 62 个 .ts + 排除 0 个 ai .js」= 62',
  );
  assert.equal(
    listSharedSourceFiles().filter((rel) => rel.endsWith('.js')).length,
    0,
    'src/shared 递归不得残留 .js（批次 3c 后 62/62 全部迁 .ts）',
  );
  assert.deepEqual(
    fs.readdirSync(path.join(ROOT, 'src/shared')).filter((name) => name.endsWith('.js')),
    [],
    'src/shared 顶层不得残留 .js（批次 2 已全部迁 .ts）',
  );
});

test('src/shared/ai 目录冻结：protocol 18 + holidays 4 + pricing 9 + 顶层 6 全部 .ts，递归 0 个 .js', () => {
  assertTsOnly(listSharedTopLevelFiles(), 35, 'src/shared 顶层');
  assert.deepEqual(
    listSharedProtocolFiles(),
    [...SHARED_PROTOCOL_FILES].sort(),
    'src/shared/ai/protocol 必须恰好 18 个 .ts 且全部在 include 内',
  );
  assertTsOnly(listSharedProtocolFiles(), 18, 'src/shared/ai/protocol');
  assert.deepEqual(
    listSharedHolidayFiles(),
    [...SHARED_HOLIDAY_FILES].sort(),
    'src/shared/ai/holidays 必须恰好 4 个 .ts 且全部在 include 内',
  );
  assertTsOnly(listSharedHolidayFiles(), 4, 'src/shared/ai/holidays');
  assert.deepEqual(
    listSharedPricingFiles(),
    [...SHARED_PRICING_FILES].sort(),
    'src/shared/ai/pricing 必须恰好 9 个 .ts 且全部在 include 内',
  );
  assertTsOnly(listSharedPricingFiles(), 9, 'src/shared/ai/pricing');
  assert.deepEqual(
    listSharedAiTopLevelFiles(),
    [...SHARED_AI_TOP_LEVEL_FILES].sort(),
    'src/shared/ai 顶层必须恰好 9 个 .ts（含 attribution/attribution-codec/key-budget-state）',
  );
  assertTsOnly(listSharedAiTopLevelFiles(), 9, 'src/shared/ai 顶层');
  assert.deepEqual(
    listSharedSourceFiles().filter((rel) => rel.startsWith('src/shared/ai/')),
    [
      ...listSharedProtocolFiles(),
      ...listSharedHolidayFiles(),
      ...listSharedPricingFiles(),
      ...listSharedAiTopLevelFiles(),
    ].sort(),
    'src/shared/ai 文件必须等于 protocol 18 + holidays 4 + pricing 9 + 顶层 6',
  );
  assert.equal(
    listSharedSourceFiles().filter((rel) => rel.startsWith('src/shared/ai/') && rel.endsWith('.js'))
      .length,
    0,
    'src/shared/ai 递归不得残留 .js',
  );
  assert.deepEqual(
    listSharedSourceFiles().filter(
      (rel) =>
        rel.startsWith('src/shared/ai/') &&
        !rel.startsWith('src/shared/ai/protocol/') &&
        !rel.startsWith('src/shared/ai/holidays/') &&
        !rel.startsWith('src/shared/ai/pricing/'),
    ),
    [...SHARED_AI_TOP_LEVEL_FILES].sort(),
    'src/shared/ai 顶层剩余文件必须与受检清单一致（8 个 .ts）',
  );
});

test('受检文件、本地声明与 src/types 骨架不含 @ts-ignore/@ts-nocheck/@ts-expect-error 与 any 压制', () => {
  for (const rel of [
    ...CHECKED_FILES,
    DECLARATION_FILE,
    VENDOR_DECLARATION_FILE,
    ...TYPE_SKELETON_FILES,
  ]) {
    const text = readText(rel);
    assert.doesNotMatch(text, /@ts-(?:nocheck|ignore|expect-error)/, `${rel} 不得使用 TS 压制指令`);
    assert.doesNotMatch(
      text,
      /@(?:type|param|returns|typedef)\s*\{[^}]*\bany\b/,
      `${rel} JSDoc 不得使用 any`,
    );
    assert.doesNotMatch(text, /:\s*any\b/, `${rel} 不得使用 any 类型`);
    if (rel.endsWith('.ts') && !rel.endsWith('.d.ts') && !rel.startsWith('src/types/')) {
      assert.doesNotMatch(
        text,
        /@(?:param|returns|type|typedef|property)\b/,
        `${rel} 迁移后的 TS 文件不得保留 JSDoc 类型标签`,
      );
    }
  }
});

test(`node:sqlite 本地声明：等价上游 ${DATABASE_SYNC}，并写明复核/移除条件`, () => {
  const text = readText(DECLARATION_FILE);
  assert.match(text, /declare module 'node:sqlite'/);
  assert.match(text, new RegExp(`export \\{ ${DATABASE_SYNC} as Database \\};`));
  assert.match(text, /复核条件/);
  assert.match(text, /移除条件/);
});

test('src/modules 迁移目录冻结：auth 10 + settings 9 + audit-detail 6 + logs 13 + profile 14 + holidays 14 + b4 21 全部 .ts，b3b 130、b3c 52、b5a 10、b5b/mcp 递归 49、b6a 递归 25、ai-assistant 8（收口）、ai-tools 42（收口）、tvbox 17（收口）、vm-metrics 9（收口）、monitor-services 9/legado 6/notifications 5/monitor-hosts 5/rule-formats/proxy 各 1（10h 收口；mcp-server 兜底常量已于 2026-12-22 删除）个 .ts', () => {
  assertTsOnly(listModuleSourceFiles('auth'), 10, 'src/modules/auth');
  assertTsOnly(listModuleSourceFiles('settings'), 9, 'src/modules/settings');
  assertTsOnly(listModuleSourceFiles('audit-detail'), 6, 'src/modules/audit-detail');
  assertTsOnly(listModuleSourceFiles('logs'), 14, 'src/modules/logs');
  assertTsOnly(listModuleSourceFiles('profile'), 14, 'src/modules/profile');
  assertTsOnly(listModuleSourceFiles('holidays'), 14, 'src/modules/holidays');
  assertTsOnly(listModuleSourceFiles('b4'), 21, 'src/modules/b4');
  // 批次 5b/5c/5d/5e/5f：b3b 已迁移文件与 notifications/subscriptions/aggregates/resources 递归 0 .js。
  assert.deepEqual(
    listB3bMigratedSourceFiles(),
    [...B3B_FILES].sort(),
    'b3b 130 个迁移文件必须与磁盘一致',
  );
  // 批次 5f：resources 递归 45/45 .ts、0 .js。
  assertB3bResourcesMigratedDirs();
  assertB3cMigratedDirs();
  assertB5aMigratedDirs();
  assertB5bMigratedDirs();
  assertB6aMigratedDirs();
  assertAiGatewayMigrationClosed();
  assertAiToolsAssistantMigrationState();
  assertBackupMigrationState();
  assertTvboxVmMigrationState();
  assertMonitorBatchMigrationState();
  assertTsOnly(listModuleSourceFiles('b3b/notifications'), 10, 'src/modules/b3b/notifications');
  assertTsOnly(listModuleSourceFiles('b3b/subscriptions'), 11, 'src/modules/b3b/subscriptions');
  assertB3bAggregateMigratedDirs();
  assert.equal(
    fs.readdirSync(path.join(ROOT, 'src/modules/b3b')).filter((name) => name.endsWith('.ts'))
      .length,
    8,
    'b3b 顶层必须恰为 8 个 .ts',
  );
  assert.deepEqual(
    listMigratedModuleSourceFiles().filter((rel) => rel.startsWith('__probe')),
    [],
    'modules 迁移目录不得残留探针文件',
  );
  assert.equal(
    listMigratedModuleSourceFiles().filter((rel) => rel.endsWith('.js')).length,
    0,
    'auth/settings/audit-detail/logs/profile/holidays/b4 递归不得残留 .js（批次 5a 后全 .ts）',
  );
  assert.equal(
    [
      ...listModuleSourceFiles('b3b/notifications'),
      ...listModuleSourceFiles('b3b/subscriptions'),
      ...listModuleSourceFiles('b3b/aggregates'),
    ].filter((rel) => rel.endsWith('.js')).length,
    0,
    'b3b notifications/subscriptions/aggregates/resources 递归不得残留 .js（批次 5f 后全 .ts）',
  );
});

// 批次 7f：20 个 infra/composition/entry .ts 全部在 --listFiles program 内。
function assertInfraCompositionEntryInProgram(repoFiles: string[]) {
  for (const rel of INFRA_COMPOSITION_ENTRY_FILES) {
    assert.ok(
      repoFiles.includes(rel),
      `${rel} 必须在受检范围内（infra/composition/entry 20/20 受检）`,
    );
  }
}

function listRepoFilesFromTsc(stdout: string): string[] {
  return stdout
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => path.isAbsolute(line) && line.startsWith(`${ROOT}${path.sep}`))
    .map(normalize)
    .filter((rel) => !rel.startsWith('node_modules/'))
    .sort();
}

function assertIncluded(repoFiles: string[], files: string[]): void {
  for (const rel of files) {
    assert.ok(repoFiles.includes(rel), `${rel} 必须在受检范围内`);
  }
}

test('受检范围冻结：--listFiles = 878 受检 TS（根入口 server.ts + 75 shared + 21 platform + 638 modules + 121 http + 22 infra/composition/entry）+ 4 个 src/types 骨架 + 本地声明 + 0 个传递加载 JS = 883 项', () => {
  const result = runTsc(['-p', 'tsconfig.backend.json', '--noEmit', '--listFiles']);
  assert.equal(result.status, 0, `${result.stderr}${result.stdout}`);
  const repoFiles = listRepoFilesFromTsc(result.stdout);
  assert.deepEqual(
    repoFiles,
    [
      ...CHECKED_FILES,
      DECLARATION_FILE,
      VENDOR_DECLARATION_FILE,
      ...TYPE_SKELETON_FILES,
      ...TRANSITIVE_JS,
    ].sort(),
  );
  assert.equal(
    repoFiles.length,
    884,
    '受检范围必须恰为 884 项（878 受检 TS + 4 types + 2 声明 + 0 个传递加载 JS）',
  );
  // 批次 10k：allowJs:false 后 program 不得再载入任何传递 JS；0 传递清单必须为空。
  assert.equal(TRANSITIVE_JS.length, 0, '批次 10k 起传递加载 JS 必须为 0');
  assert.deepEqual(EXCLUDED_PLATFORM_FILES, []);
  assert.deepEqual(EXCLUDED_SHARED_AI_FILES, [], 'ai 排除清单必须为空（0 个 ai .js）');
  assert.deepEqual(EXCLUDED_MODULE_FILES, [], 'modules 排除清单必须为空（0 个 modules .js）');
  assertIncluded(repoFiles, MODULES_FILES);
  assertIncluded(repoFiles, CONTRACTS_FILES);
  assertIncluded(repoFiles, ROUTES_FILES);
  assertIncluded(repoFiles, FASTIFY_TOP_FILES);
  assertInfraCompositionEntryInProgram(repoFiles);
  assertIncluded(repoFiles, SHARED_AI_TOP_LEVEL_FILES);
  assertIncluded(repoFiles, listSharedProtocolFiles());
  assertIncluded(repoFiles, listSharedHolidayFiles());
  assertIncluded(repoFiles, listSharedPricingFiles());
  assertIncluded(repoFiles, listPlatformSourceFiles());
  assertIncluded(repoFiles, listSharedTopLevelFiles());
});

test('typecheck:backend 可运行且声明所用配置', () => {
  const expected = readJson('package.json').devDependencies['@typescript/native'].split('@').at(-1);
  const result = spawnSync(process.execPath, ['scripts/typecheck-backend.ts'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, `${result.stderr}${result.stdout}`);
  const output = `${result.stdout}${result.stderr}`;
  assert.match(output, /typecheck:backend：/);
  assert.ok(output.includes(expected), `输出应含 package.json 声明的 TS 版本 ${expected}`);
  assert.match(output, /tsconfig\.backend\.json/);
  // 批次 8a：typecheck:test 入口可运行，且 tsconfig.test.json 的 program 覆盖磁盘全部
  // `test/*.test.ts`（文件级 exclude 会让该断言失败；运行期执行由 npm test 覆盖）。
  const testResult = spawnSync(process.execPath, ['scripts/typecheck-test.ts'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  assert.equal(testResult.status, 0, `${testResult.stderr}${testResult.stdout}`);
  const testOutput = `${testResult.stdout}${testResult.stderr}`;
  assert.match(testOutput, /typecheck:test：/);
  assert.match(testOutput, /tsconfig\.test\.json/);
  const listFiles = spawnSync(TSC, ['-p', 'tsconfig.test.json', '--noEmit', '--listFiles'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  assert.equal(listFiles.status, 0, listFiles.stderr);
  const listed = new Set(
    listFiles.stdout
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => path.resolve(line)),
  );
  const diskEntries = fs
    .readdirSync(path.join(ROOT, 'test'), { recursive: true })
    .map((name) => String(name))
    .sort();
  const diskTs = diskEntries.filter((name) => name.endsWith('.ts'));
  assert.ok(diskTs.length > 0);
  // 536 + 1（4.30 体检批 1 plugin-host-update-cache-clear）+ 5（批 2：pat-purge / resource-kind-mapping /
  // b6a-expiry-pushdown-equivalence / b1-messages-model-fallback / plugin-host-api-auth-rate）
  // + 5（批 3：infra-bounded-log-queue / w1-2-real-entry-shutdown / helpers/access-log-flush /
  // w1-3-list-pushdown / w1-3-subscription-list）+ 1（Safari CSP 修复：plugin-host-ui-csp）= 548。
  if (!PUBLIC_TREE) assert.equal(diskTs.length, 548);
  const listedTestTs = [...listed].filter(
    (file) => file.startsWith(path.join(ROOT, 'test') + path.sep) && file.endsWith('.ts'),
  );
  assert.equal(listedTestTs.length, diskTs.length, 'test/**/*.ts program 必须覆盖磁盘文件');
  assert.deepEqual(
    diskEntries.filter((name) => /\.(js|mjs)$/.test(name)),
    [],
    'test/** 不得残留 .js/.mjs',
  );
  const missing = diskTs.filter((name) => !listed.has(path.join(ROOT, 'test', name)));
  assert.deepEqual(missing, [], 'tsconfig.test.json program 缺少 test/**/*.ts');
});

test('本地声明不可省略：仅 @types/node 时 Database 解析失败，加入声明后通过', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-sqlite-decl-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const probe = path.join(dir, 'probe.js');
  fs.writeFileSync(
    probe,
    [
      "import { Database } from 'node:sqlite';",
      "const memory = new Database(':memory:');",
      "memory.exec('CREATE TABLE probe (value INTEGER)');",
      "memory.prepare('INSERT INTO probe (value) VALUES (?)').run(1);",
      "memory.prepare('SELECT value FROM probe').get();",
      "memory.prepare('SELECT value FROM probe').all();",
      'memory.close();',
    ].join('\n'),
  );
  const compilerOptions = {
    allowJs: true,
    checkJs: true,
    noEmit: true,
    skipLibCheck: true,
    strict: false,
    noImplicitAny: true,
    module: 'nodenext',
    moduleResolution: 'nodenext',
    target: 'es2022',
    types: ['node'],
    typeRoots: [path.join(ROOT, 'node_modules', '@types')],
  };
  const writeConfig = (name: string, files: string[]) => {
    const configPath = path.join(dir, name);
    fs.writeFileSync(configPath, JSON.stringify({ compilerOptions, files }, null, 2));
    return configPath;
  };
  const withoutDeclaration = runTsc([
    '-p',
    writeConfig('tsconfig-without.json', [probe]),
    '--noEmit',
  ]);
  assert.notEqual(withoutDeclaration.status, 0, '缺少本地声明时类型检查必须失败');
  assert.match(
    `${withoutDeclaration.stdout}${withoutDeclaration.stderr}`,
    /has no exported member 'Database'/,
  );
  const withDeclaration = runTsc([
    '-p',
    writeConfig('tsconfig-with.json', [path.join(ROOT, DECLARATION_FILE), probe]),
    '--noEmit',
  ]);
  assert.equal(withDeclaration.status, 0, `${withDeclaration.stderr}${withDeclaration.stdout}`);
});

test('checkJs:false 反证：TS 依赖的未迁移 JS 有隐式 any 也不报错；checkJs:true 时报错', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-checkjs-off-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const dep = path.join(dir, 'dep.js');
  fs.writeFileSync(dep, 'export function addOne(value) {\n  return value + 1;\n}\n');
  const main = path.join(dir, 'main.ts');
  // 说明符用变量拼接：避免 b7 的「相对 import 目标必须存在」静态扫描把本测试的
  // 临时夹具字符串误判为仓库内 import（夹具只在临时目录生成、用后删除）。
  const depSpecifier = `.${path.sep}dep.js`;
  fs.writeFileSync(main, `import { addOne } from '${depSpecifier}';\nconsole.log(addOne(1));\n`);
  const baseOptions = {
    allowJs: true,
    noEmit: true,
    skipLibCheck: true,
    strict: false,
    noImplicitAny: true,
    module: 'nodenext',
    moduleResolution: 'nodenext',
    target: 'es2022',
    types: [] as string[],
  };
  const writeConfig = (name: string, checkJs: boolean) => {
    const configPath = path.join(dir, name);
    fs.writeFileSync(
      configPath,
      JSON.stringify({ compilerOptions: { ...baseOptions, checkJs }, files: [main] }, null, 2),
    );
    return configPath;
  };
  // 批次 4b 口径：只查 TS，传递 JS 的隐式 any 不进入 typecheck。
  const off = runTsc(['-p', writeConfig('tsconfig-off.json', false), '--noEmit']);
  assert.equal(off.status, 0, `${off.stderr}${off.stdout}`);
  // 反证：同一输入若 checkJs:true 必须报隐式 any，证明上面的 0 error 来自 checkJs:false。
  const on = runTsc(['-p', writeConfig('tsconfig-on.json', true), '--noEmit']);
  assert.notEqual(on.status, 0, 'checkJs:true 时传递 JS 的隐式 any 必须报错');
  assert.match(`${on.stdout}${on.stderr}`, /implicitly has an 'any' type/);
});
