import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

/*
 * P8-R3 文档/UI 文案契约：使用说明、归档迁移文档、MCP 文档与聚合公开路径提示
 * 必须采用“一次性全量重随机、旧链接 404、Token 不变”的新口径，
 * 同时保留“正常改名/成员调整不改链接”的有效说明。
 * 2026-11-13 文档规范化：R3 说明迁至 docs/usage.md，refactor 文档归档到 docs/archive/。
 */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function read(relative) {
  return fs.readFileSync(path.join(root, relative), 'utf8');
}

const exists = (relative) => fs.existsSync(path.join(root, relative));

function assertAbsent(text, phrases) {
  for (const phrase of phrases) {
    assert.equal(text.includes(phrase), false, `文档仍包含旧口径：${phrase}`);
  }
}

test('使用说明：R3 迁移说明完整，旧“链接不变”口径已限定', () => {
  const usage = read('docs/usage.md');
  assertAbsent(usage, [
    '所有既有 slug 与公开链接逐字节保持不变；不迁移、不重定向、不执行迁移脚本。新规则只影响新对象。',
    '既有 slug 与公开链接逐字节保持不变',
    '不迁移、不重定向、不执行迁移脚本',
    'slug 不可修改，旧链接保持不变。',
    '保留手填 / 修改；家庭状态页保留自定义路径',
  ]);
  const required = [
    '### 既有 slug 全量重随机迁移（P8-R3）',
    'node scripts/migrate-slug-rerandom.js',
    '--report',
    '--apply',
    '--recover',
    '--force-rerandom',
    'settings.slug_rerandom_marker',
    'SLUG_RERANDOM_ALREADY_APPLIED',
    'subdeck.slug-rerandom',
    '旧公开链接全部失效并返回 404',
    '不提供 301/302、别名或历史查询',
    '不轮换、不创建、不补齐任何 Token',
    'tool_scope',
    'P9 生产 `--apply` 前必须完整备份数据库与 `secret.key`',
    '用户逐条审阅旧→新清单后明确确认',
    '改名不影响链接',
    '--plan',
    '--plan-sha256',
    'plan_sha256',
    '不在报告 JSON 内',
    'sha256sum <report.json>',
    '禁止并发执行 `--report` 或 `--apply`',
    'PLAN_FILE_OWNER',
    'PLAN_SHA256_REQUIRED',
    'PLAN_SHA256_MISMATCH',
    'PLAN_FILE_MODE',
    '非预审计划',
    'PLAN_NOT_REVIEWED',
    'REPORT_SIDECAR_PRESENT',
    'REPORT_DIR_MODE',
    'REALTEST_TARGET_FORBIDDEN',
    'RECOVER_REPORT_UNTRUSTED',
    '--allow-missing-secret-key',
    'SECRET_KEY_MISSING',
    '--require-quiet',
    'wal_checkpoint(TRUNCATE)',
    'status-<8位小写 base36>',
    'token_endpoint_mismatch',
    'endpoint_disabled',
    '/cc/<slug>/v1/*',
    'data/.slug-rerandom-*.tmp-*',
    'RECOVER_PLACEHOLDER_ONLY',
    '非空 JSON',
    'kind=prod',
    'COMMIT',
  ];
  for (const phrase of required) assert.ok(usage.includes(phrase), `docs/usage.md 缺少：${phrase}`);
});

// 历史归档被 scripts/open-source-manifest.json 的 `docs/archive/**` 排除，不随公开仓库发布；
// 公开树运行时这些文件不存在，归档断言跳过，公开文档断言始终执行。
const ARCHIVE_DOCS = ['docs/archive/refactor-plan.md', 'docs/archive/product-mcp-gateway-next.md'];
const hasArchiveDocs = ARCHIVE_DOCS.every(exists);

test('公开文档：R3 全量重随机不新增或删除 AI 工具', () => {
  const assistant = read('docs/ai-assistant-mcp.md');
  assert.ok(
    assistant.includes('既有 slug 全量重随机迁移不新增或删除 AI 工具'),
    'ai-assistant-mcp 未说明 R3 不新增工具',
  );
  assert.ok(assistant.includes('助手 26、MCP 暴露 22'), 'ai-assistant-mcp 数量契约被改动');
  assert.ok(assistant.includes('toolScope'), 'ai-assistant-mcp 未说明 toolScope 前缀重写');
});

test(
  '归档迁移文档：R3 命令、marker、force、非轮换与重新拉取说明（公开树跳过）',
  { skip: hasArchiveDocs ? false : 'docs/archive/** 被公开清单排除' },
  () => {
    const refactor = read('docs/archive/refactor-plan.md');
    assert.ok(refactor.includes('P8-R3'), 'refactor-plan 未标注 R3 口径');
    for (const phrase of [
      'migrate-slug-rerandom.js',
      '--force-rerandom',
      'SLUG_RERANDOM_ALREADY_APPLIED',
      'slug_rerandom_marker',
      'tool_scope',
      '不是 Token 轮换',
      '旧链接全部 404',
      '--plan',
      '--plan-sha256',
      'plan_sha256',
      '不在报告 JSON 内',
      'sha256sum <report.json>',
      '禁止并发执行 `--report` 或 `--apply`',
      'PLAN_FILE_OWNER',
      'PLAN_NOT_REVIEWED',
      'REPORT_SIDECAR_PRESENT',
      'REPORT_DIR_MODE',
      'REALTEST_TARGET_FORBIDDEN',
      'RECOVER_REPORT_UNTRUSTED',
      '--allow-missing-secret-key',
      'SECRET_KEY_MISSING',
      'wal_checkpoint(TRUNCATE)',
      '家庭状态页三态',
      'data/.slug-rerandom-*.tmp-*',
      'RECOVER_PLACEHOLDER_ONLY',
      '非空 JSON',
      'kind=prod',
      'COMMIT',
    ]) {
      assert.ok(refactor.includes(phrase), `refactor-plan 缺少：${phrase}`);
    }

    const gateway = read('docs/archive/product-mcp-gateway-next.md');
    for (const phrase of [
      'P8-R3',
      '一次性全量重随机',
      'tools/list',
      'tool_not_found',
      'toolScope',
      '不是 Token 轮换',
    ]) {
      assert.ok(gateway.includes(phrase), `product-mcp-gateway-next 缺少：${phrase}`);
    }
  },
);

test('聚合公开路径提示：新文案生效且前端测试同步', () => {
  const component = read('web/src/pages/aggregates/profile-sections.tsx');
  const uiTest = read('web/src/pages/aggregates/aggregates-ui.test.tsx');
  const hint = '公开路径不可修改；一次性全量迁移会将其重随机，旧链接将失效。';
  for (const [name, text] of [
    ['profile-sections.tsx', component],
    ['aggregates-ui.test.tsx', uiTest],
  ]) {
    assert.ok(text.includes(hint), `${name} 缺少新提示`);
    assert.equal(text.includes('slug 不可修改，旧链接保持不变。'), false, `${name} 仍有旧提示`);
  }
});
