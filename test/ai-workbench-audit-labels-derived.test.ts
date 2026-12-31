/*
 * 审计动作标签派生锁（4.38.0 遗留清尾 D）：
 * 读取前端日志标签表源码（logs-labels.ts），断言后端全部工作台审计动作常量都有中文标签
 * （产出十动作、触发器七动作 + bootstrap、提案八动作、TVBox 两动作、ai.run.started + 四个终态、
 * ai.config.updated / ai.conversation.deleted、ai.chat / ai.key_reveal）；
 * 匹配数少于 35 或任一常量缺失即失败（零命中不得通过）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { OUTPUT_AUDIT_ACTIONS } from '../src/modules/ai-workbench/outputs/audit.js';
import { TRIGGER_AUDIT_ACTIONS } from '../src/modules/ai-workbench/triggers/audit.js';
import { BOOTSTRAP_AUDIT_ACTION } from '../src/modules/ai-workbench/triggers/bootstrap.js';
import { PROPOSAL_AUDIT_ACTIONS } from '../src/modules/ai-workbench/proposals/audit.js';
import { TERMINAL_STATUSES } from '../src/modules/ai-workbench/runtime/constants.js';
import { AGENT_AUDIT_ACTIONS } from '../src/modules/ai-workbench/roles/role-constants.js';
import { CONVERSATION_EXPORT_AUDIT_ACTION } from '../src/modules/ai-workbench/export/conversation-export.js';
import { TVBOX_AUDIT_ACTIONS } from '../src/modules/ai-workbench/tvbox/messages.js';
import { EXTERNAL_AUDIT_ACTIONS } from '../src/shared/external-mcp/constants.js';

const LABELS_SOURCE = path.join(process.cwd(), 'web/src/pages/logs/logs-labels.ts');

function parseActionLabels(source: string): Map<string, string> {
  const labels = new Map<string, string>();
  const pattern = /'([a-z0-9_.]+)':\s*'([^']+)'/g;
  for (const match of source.matchAll(pattern)) {
    labels.set(match[1], match[2]);
  }
  return labels;
}

test('D 派生锁：前端标签表覆盖后端全部工作台审计动作常量（含 ai.run 四终态）', () => {
  const source = fs.readFileSync(LABELS_SOURCE, 'utf8');
  const labels = parseActionLabels(source);
  assert.ok(labels.size >= 47, `标签匹配数应 ≥ 47（实际 ${labels.size}），防止正则失效空转通过`);
  const required = [
    ...Object.values(OUTPUT_AUDIT_ACTIONS),
    ...Object.values(TRIGGER_AUDIT_ACTIONS),
    BOOTSTRAP_AUDIT_ACTION,
    ...Object.values(PROPOSAL_AUDIT_ACTIONS),
    'ai.run.started',
    ...TERMINAL_STATUSES.map((status) => `ai.run.${status}`),
    'ai.config.updated',
    'ai.conversation.deleted',
    'ai.agent.budget_update',
    ...Object.values(AGENT_AUDIT_ACTIONS),
    ...Object.values(TVBOX_AUDIT_ACTIONS),
    ...Object.values(EXTERNAL_AUDIT_ACTIONS),
    CONVERSATION_EXPORT_AUDIT_ACTION,
    'ai.chat',
    'ai.key_reveal',
  ];
  assert.ok(required.length >= 47, '后端动作常量集合至少 47 项（含外部 MCP 四动作）');
  const missing = required.filter((action) => !labels.has(action));
  assert.deepEqual(missing, [], '后端全部动作常量均有中文标签');
  for (const action of required) {
    const label = labels.get(action) ?? '';
    assert.ok(label.length > 0, `${action} 标签非空`);
    assert.equal(label.includes('已'), false, `${action} 标签不带「已」`);
  }
  // 源码正则锁两行保持原格式（与 fastify-b3a-secrets.test.ts 同口径）。
  assert.match(source, /'ai\.chat': '旧版 AI 对话'/);
  assert.match(source, /'ai\.key_reveal': '查看 AI 密钥'/);
});
