import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

/*
 * AC-R2-08：AI 助手 / MCP 现状文档必须给出可核对的事实，且不得声称“已接入 MCP”。
 * 只校验文档口径，不校验 MCP / 鉴权 / 计费代码（本轮未改）。
 */

const repoRoot = path.resolve(import.meta.dirname, '..');
const docPath = path.join(repoRoot, 'docs/ai-assistant-mcp.md');

test('AI 助手/MCP 文档：结论、工具数量、鉴权与计费口径齐全且无“已接入”表述', () => {
  assert.ok(fs.existsSync(docPath), 'docs/ai-assistant-mcp.md 必须存在');
  const text = fs.readFileSync(docPath, 'utf8');

  for (const fact of [
    'MCP transport/client',
    '不会调用',
    'AI_TOOL_REGISTRY',
    'executeAiTool',
    '25',
    '21',
    'session',
    'Bearer',
    'scope',
    '限流',
    '计费',
    '单独立项',
    '极高',
    '本轮未实现 MCP client',
  ]) {
    assert.ok(text.includes(fact), `文档必须写明：${fact}`);
  }

  assert.doesNotMatch(text, /已接入\s*MCP/u, '不得声称 AI 助手已接入 MCP');
  assert.doesNotMatch(text, /已经接入\s*MCP/u, '不得声称 AI 助手已经接入 MCP');
  assert.equal(text.includes('web_search'), false, '文档不得再包含 web_search 工具');
  assert.equal(text.includes('search_unconfigured'), false, '文档不得再包含 search_unconfigured');
});
