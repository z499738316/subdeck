import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-tool-registry-'));
process.env.DATA_DIR = dataDir;

const { AI_TOOL_REGISTRY, AI_TOOL_SPECS } = await import('../src/modules/ai-tools/service.js');
const {
  TOOL_CATEGORIES,
  TOOL_RISKS,
  TOOL_SCOPES,
  createToolRegistry,
  validateToolRegistry,
  toOpenAiSpec,
  toMcpTool,
} = await import('../src/shared/tool-registry.js');
const { db } = await import('../src/db.js');

test.after(() => {
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('Registry 共 26 个工具，原 19 个全部保留，新增 7 个 P0 工具', () => {
  assert.equal(AI_TOOL_REGISTRY.length, 26);
  assert.equal(AI_TOOL_SPECS.length, 26);
  assert.equal(AI_TOOL_REGISTRY.every((tool) => typeof tool.handler === 'function'), true);

  const names = AI_TOOL_REGISTRY.map((tool) => tool.name);
  for (const name of [
    'analyze_mihomo_rules',
    'fetch_url',
    'get_aggregate',
    'get_app_help',
    'get_recent_issues',
    'get_tvbox_resource',
    'inspect_site',
    'inspect_tvbox_resource',
    'list_aggregates',
    'list_resources',
    'list_subscriptions',
    'list_tvbox_resources',
    'probe_tvbox_api',
    'propose_create_resource',
    'propose_merge_tvbox_sites',
    'propose_remove_tvbox_sites',
    'propose_update_resource',
    'test_ai_model',
    'validate_tvbox_config',
  ]) {
    assert.ok(names.includes(name), `缺少旧工具 ${name}`);
  }
  for (const name of [
    'fetch_raw',
    'inspect_page_structure',
    'web_search',
    'read_resource_content',
    'validate_resource',
    'test_tvbox_site',
    'test_legado_book_source',
  ]) {
    assert.ok(names.includes(name), `缺少新工具 ${name}`);
  }
  assert.equal(new Set(names).size, names.length);
});

test('每条记录字段完整且由同一份记录驱动 schema/处理器/展示', () => {
  for (const tool of AI_TOOL_REGISTRY) {
    assert.match(tool.name, /^[a-z][a-z0-9_]{1,63}$/);
    assert.ok(tool.title.length > 0);
    assert.ok(tool.description.length >= 20);
    assert.equal(typeof tool.handler, 'function');
    assert.ok(TOOL_CATEGORIES.includes(tool.category));
    assert.ok(TOOL_RISKS.includes(tool.risk));
    assert.ok(TOOL_SCOPES.includes(tool.scopes[0]));
    assert.equal(tool.inputSchema.type, 'object');
    assert.equal(typeof tool.label, 'function');
    assert.equal(typeof tool.describe, 'function');
    assert.equal(typeof tool.summarize, 'function');
    assert.equal(Object.isFrozen(tool), true);
    assert.equal(Object.isFrozen(tool.scopes), true);
  }
});

test('分类分布与 P0 暴露边界：propose_* 与写工具不进 MCP', () => {
  const counts = {};
  for (const tool of AI_TOOL_REGISTRY) counts[tool.category] = (counts[tool.category] || 0) + 1;
  assert.deepEqual(counts, {
    resource: 6,
    content: 6,
    check: 4,
    subscription: 1,
    ai: 3,
    system: 2,
    admin: 4,
  });

  const writeTools = AI_TOOL_REGISTRY.filter((tool) => tool.risk === 'write');
  assert.ok(writeTools.length > 0);
  for (const tool of writeTools) {
    assert.equal(tool.mcpExposed, false, `${tool.name} 不应暴露给 MCP`);
  }
  const exposed = AI_TOOL_REGISTRY.filter((tool) => tool.mcpExposed && tool.risk !== 'write');
  assert.equal(exposed.length, 22);
  assert.equal(exposed.some((tool) => tool.name.startsWith('propose_')), false);
});

test('OpenAI 与 MCP schema 由 Registry 生成且拒绝未知字段', () => {
  const record = AI_TOOL_REGISTRY.find((tool) => tool.name === 'fetch_raw');
  const openai = toOpenAiSpec(record);
  assert.equal(openai.type, 'function');
  assert.equal(openai.function.name, 'fetch_raw');
  assert.equal(openai.function.parameters.additionalProperties, false);
  assert.equal(openai.function.parameters.properties.url.type, 'string');

  const mcp = toMcpTool(record);
  assert.equal(mcp.name, 'fetch_raw');
  assert.equal(mcp.inputSchema.additionalProperties, false);
  assert.equal(mcp.annotations.readOnlyHint, true);
  assert.equal(mcp.annotations.openWorldHint, true);

  const propose = AI_TOOL_REGISTRY.find((tool) => tool.name === 'propose_create_resource');
  assert.equal(toMcpTool(propose).annotations.readOnlyHint, false);
});

test('Registry 校验会拒绝缺字段、重复名和未知分类', () => {
  const base = {
    name: 'demo_tool',
    title: '演示',
    description: '这是一个用于测试的演示工具，描述长度超过二十个字符。',
    inputSchema: { type: 'object', properties: {} },
    handler: () => ({}),
    category: 'system',
    risk: 'read',
    scopes: ['read'],
    label: () => '演示',
    describe: () => '',
    summarize: () => '',
  };
  assert.deepEqual(validateToolRegistry([base]), []);
  assert.deepEqual(validateToolRegistry([base, base]).some((error) => error.includes('重复')), true);
  assert.deepEqual(
    validateToolRegistry([{ ...base, category: 'unknown' }]).some((error) => error.includes('category')),
    true
  );
  assert.throws(() => createToolRegistry([{ ...base, name: 'Bad-Name' }]), /工具注册表无效/);
  const frozen = createToolRegistry([base]);
  assert.equal(Object.isFrozen(frozen), true);
});
