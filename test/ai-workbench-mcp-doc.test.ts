import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

/*
 * 批次 5：AI 工作台/MCP 文档守卫（承接旧 ai-assistant-mcp-doc）。
 * 只校验文档口径：MCP 工具表数量与代码一致、工作台能力数与登记一致、
 * 下线记录四件事齐备；不校验 MCP / 鉴权 / 计费代码。
 */

const repoRoot = path.resolve(import.meta.dirname, '..');
const docPath = path.join(repoRoot, 'docs/ai-workbench-mcp.md');
const registryPath = path.join(repoRoot, 'src/modules/ai-tools/definitions/index.ts');
const toolsSchemasPath = path.join(repoRoot, 'src/modules/ai-workbench/tools/schemas.ts');
const writeSchemasPath = path.join(repoRoot, 'src/modules/ai-workbench/tools/write-schemas.ts');

test('AI 工作台/MCP 文档：三部分齐备且下线记录四件事在场', () => {
  assert.ok(fs.existsSync(docPath), 'docs/ai-workbench-mcp.md 必须存在');
  const text = fs.readFileSync(docPath, 'utf8');
  for (const needle of [
    '## 1. 内置 MCP',
    '## 2. AI 工作台',
    '## 3. 下线记录',
    '唯一',
    'Bearer',
    '21',
    '12',
    '限流',
    '计费',
    '提案',
  ]) {
    assert.ok(text.includes(needle), `文档缺少要点：${needle}`);
  }
  // 下线记录四件事（T27-4）：404 / 全局密钥不再明文 / 旧审计保留 / 两个独立入口。
  assert.ok(text.includes('返回未找到') || text.includes('404'), '下线记录缺 404 口径');
  assert.ok(text.includes('不再提供明文查看'), '下线记录缺全局密钥口径');
  assert.ok(text.includes('旧审计记录保留'), '下线记录缺审计口径');
  assert.ok(text.includes('两个独立入口'), '下线记录缺双入口口径');
  // 现行口径不含「AI 助手」称谓（下线记录的「旧版 AI 助手」为历史名称引用，允许）。
  for (const match of text.matchAll(/AI 助手/g)) {
    const before = text.slice(Math.max(0, match.index - 40), match.index);
    assert.ok(
      /旧|下线/.test(before),
      `文档出现未标注历史的「AI 助手」称谓：…${before.slice(-20)}…`,
    );
  }
});

test('AI 工作台/MCP 文档：MCP 数量与注册表代码一致', () => {
  const doc = fs.readFileSync(docPath, 'utf8');
  const registry = fs.readFileSync(registryPath, 'utf8');
  const specOrderMatch = /TOOL_SPEC_ORDER = \[([\s\S]*?)\]/.exec(registry);
  assert.ok(specOrderMatch, 'definitions/index.ts 缺 TOOL_SPEC_ORDER');
  const names = [...specOrderMatch[1].matchAll(/'([a-z0-9_]+)'/g)].map((m) => m[1]);
  assert.equal(names.length, 25, '注册表恰 25 项');
  assert.ok(doc.includes('`AI_TOOL_REGISTRY` 共 25 条记录'), '文档须写明注册表总数');
  assert.ok(doc.includes('**21** 个非写工具'), '文档须写明 MCP 暴露 21');
  assert.ok(doc.includes('**12** 个本地只读工具'), '文档须写明 readonly Profile 12');
});

function readToolNamesFrom(fileName: string, pattern: RegExp, label: string): string[] {
  const source = fs.readFileSync(
    new URL(`../src/modules/ai-workbench/tools/${fileName}`, import.meta.url),
    'utf8',
  );
  const match = pattern.exec(source);
  assert.ok(match, label);
  return [...match[1].matchAll(/'([a-z][a-z0-9_]*)'/g)].map((m) => m[1]);
}

function readExtraWriteNames(): string[] {
  const groups: Array<[string, RegExp, string]> = [
    [
      'trigger-write-schemas.ts',
      /TRIGGER_WRITE_TOOL_NAMES: readonly TriggerToolName\[\] = Object.freeze\(\[([\s\S]*?)\]\)/,
      'trigger-write-schemas.ts 缺 TRIGGER_WRITE_TOOL_NAMES',
    ],
    [
      'output-write-schemas.ts',
      /OUTPUT_WRITE_TOOL_NAMES: readonly OutputToolName\[\] = Object\.freeze\(\[([\s\S]*?)\]\)/,
      'output-write-schemas.ts 缺 OUTPUT_WRITE_TOOL_NAMES',
    ],
    [
      'config-write-schemas.ts',
      /CONFIG_WRITE_TOOL_NAMES = Object\.freeze\(\[([\s\S]*?)\] as const\)/,
      'config-write-schemas.ts 缺 CONFIG_WRITE_TOOL_NAMES',
    ],
    [
      'budget-write-schemas.ts',
      /BUDGET_WRITE_TOOL_NAMES = Object\.freeze\(\[([\s\S]*?)\] as const\)/,
      'budget-write-schemas.ts 缺 BUDGET_WRITE_TOOL_NAMES',
    ],
    [
      'tvbox-write-schemas.ts',
      /TVBOX_WRITE_TOOL_NAMES: readonly TvboxWriteToolName\[\] = Object\.freeze\(\[([\s\S]*?)\]\)/,
      'tvbox-write-schemas.ts 缺 TVBOX_WRITE_TOOL_NAMES',
    ],
    [
      'adopt-write-schemas.ts',
      /ADOPT_DRAFT_TOOL_NAMES: readonly AdoptDraftToolName\[\] = Object\.freeze\(\[([\s\S]*?)\]\)/,
      'adopt-write-schemas.ts 缺 ADOPT_DRAFT_TOOL_NAMES',
    ],
    [
      'plan-write-schemas.ts',
      /PLAN_WRITE_TOOL_NAMES: readonly PlanWriteToolName\[\] = Object\.freeze\(\[([\s\S]*?)\]\)/,
      'plan-write-schemas.ts 缺 PLAN_WRITE_TOOL_NAMES',
    ],
  ];
  return groups.flatMap(([file, pattern, label]) => readToolNamesFrom(file, pattern, label));
}

test('AI 工作台/MCP 文档：工作台能力数与登记一致（43 只读 + 33 写/删除）', () => {
  const doc = fs.readFileSync(docPath, 'utf8');
  const tools = fs.readFileSync(toolsSchemasPath, 'utf8');
  const writeTools = fs.readFileSync(writeSchemasPath, 'utf8');
  const readCount = /export const TOOL_NAMES = \[([\s\S]*?)\] as const/.exec(tools);
  assert.ok(readCount, 'schemas.ts 缺 TOOL_NAMES');
  const readNames = [...readCount[1].matchAll(/'([a-z][a-z0-9_]*)'/g)].map((m) => m[1]);
  // Phase 2 批 1 起：路由承载清单（ROUTING_WRITE_TOOL_NAMES）与非路由清单
  //（TRIGGER_WRITE_TOOL_NAMES）分开读取，合并断言恰 18（数量从源码清单统计，不写死）。
  const routingCount = /const ROUTING_WRITE_TOOL_NAMES = \[([\s\S]*?)\] as const/.exec(writeTools);
  assert.ok(routingCount, 'write-schemas.ts 缺 ROUTING_WRITE_TOOL_NAMES');
  const extraWriteNames = readExtraWriteNames();
  const routingNames = [...routingCount[1].matchAll(/'([a-z][a-z0-9_]*)'/g)].map((m) => m[1]);
  const writeNames = [...routingNames, ...extraWriteNames];
  // Phase 4 批 6：+ TVBox 2 / adopt 1 / plan 1 与只读通知渠道 1 → 只读 43、写/删除 33。数字从源码清单统计。
  assert.equal(readNames.length, 43, `只读能力恰 43（实际 ${readNames.length}）`);
  assert.equal(writeNames.length, 33, `写/删除能力恰 33（实际 ${writeNames.length}）`);
  assert.ok(
    doc.includes(`只读能力 ${readNames.length} 项 + 写 / 删除提案能力 ${writeNames.length} 项`),
    '文档能力数与代码不一致',
  );
  // validate_resource（批次 5）/ analyze_mihomo_rules（批次 6）已登记；
  // test_ai_model 不在能力清单（负面锁定，T26-03）。
  assert.ok(readNames.includes('validate_resource'), '批次 5 登记 validate_resource 缺失');
  assert.ok(readNames.includes('analyze_mihomo_rules'), '批次 6 登记 analyze_mihomo_rules 缺失');
  assert.equal(
    readNames.includes('test_ai_model') || writeNames.includes('test_ai_model'),
    false,
    'test_ai_model 不得进工作台能力清单',
  );
});
