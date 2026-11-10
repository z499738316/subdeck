import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-task-budget-'));
process.env.DATA_DIR = dataDir;

const {
  AI_TASK_KEYS,
  AI_TASK_BUDGETS,
  AI_SYNC_BUDGET_CAP_MS,
  getAiTaskBudget,
  normalizeAiTask,
  runAiChat,
} = await import('../src/modules/ai-assistant/service.js');
const { db } = await import('../src/db.js');
const { updateSettings } = await import('../src/settings.js');

const originalFetch = globalThis.fetch;
test.after(() => {
  globalThis.fetch = originalFetch;
  delete process.env.SUB_DECK_AI_PROXY_TIMEOUT_CONFIRMED;
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

function toolCall(id, name = 'list_resources', args = {}) {
  return {
    id,
    type: 'function',
    function: { name, arguments: JSON.stringify(args) },
  };
}

function toolRound(calls) {
  return jsonResponse({
    model: 'mock-model',
    choices: [
      {
        finish_reason: 'tool_calls',
        message: { role: 'assistant', content: null, tool_calls: calls },
      },
    ],
  });
}

function stopRound(content = '阶段完成。') {
  return jsonResponse({
    model: 'mock-model',
    choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }],
  });
}

function configureAi() {
  updateSettings({
    aiBaseUrl: 'http://93.184.216.34/v1',
    aiModel: 'mock-model',
    aiApiKey: 'test-key',
  });
}

test('任务预算：默认 chat，diagnose/generate_source 轮次与调用上限固定', () => {
  assert.deepEqual(AI_TASK_KEYS, ['chat', 'diagnose', 'generate_source']);
  assert.equal(normalizeAiTask(undefined), 'chat');
  assert.equal(normalizeAiTask(''), 'chat');
  assert.throws(() => normalizeAiTask('unknown'), /不支持的任务类型/);

  const chat = getAiTaskBudget('chat');
  assert.equal(chat.maxRounds, 6);
  assert.equal(chat.maxToolCalls, 12);
  assert.equal(chat.budgetMs, 170_000);
  assert.equal(chat.capped, false);

  const diagnose = getAiTaskBudget('diagnose');
  assert.equal(diagnose.maxRounds, 10);
  assert.equal(diagnose.maxToolCalls, 20);
  assert.equal(diagnose.budgetMs, 240_000);
  assert.equal(diagnose.toolResultChars, 20_000);

  const generate = getAiTaskBudget('generate_source');
  assert.equal(generate.maxRounds, 16);
  assert.equal(generate.maxToolCalls, 30);
  assert.equal(generate.budgetMs, AI_SYNC_BUDGET_CAP_MS);
  assert.equal(generate.declaredBudgetMs, 300_000);
  assert.equal(generate.capped, true);
  assert.equal(AI_TASK_BUDGETS.generate_source.toolResultChars, 32_000);
});

test('代理超时确认后才启用 300s；环境变量优先于设置', () => {
  process.env.SUB_DECK_AI_PROXY_TIMEOUT_CONFIRMED = '1';
  const confirmed = getAiTaskBudget('generate_source');
  assert.equal(confirmed.budgetMs, 300_000);
  assert.equal(confirmed.capped, false);
  assert.equal(confirmed.longTaskConfirmed, true);
  process.env.SUB_DECK_AI_PROXY_TIMEOUT_CONFIRMED = '0';
});

test('chat 达到轮次上限：返回已完成/未完成/建议下一步，预算字段完整', async () => {
  configureAi();
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return toolRound([toolCall(`call_${calls}`)]);
  };

  const result = await runAiChat({
    messages: [{ role: 'user', content: '看看我的资源' }],
    task: 'chat',
  });

  assert.equal(result.budget.task, 'chat');
  assert.equal(result.budget.stopReason, 'rounds');
  assert.equal(result.budget.rounds, 6);
  assert.equal(result.budget.toolCalls, 6);
  assert.equal(result.steps.filter((step) => step.name === 'list_resources').length, 6);
  assert.ok(result.steps.some((step) => step.name === 'limit'));
  assert.match(result.reply, /已完成：/);
  assert.match(result.reply, /未完成：模型轮次已达上限/);
  assert.match(result.reply, /建议下一步：/);
  assert.equal(calls >= 6, true);
});

test('chat 达到工具调用上限：超出的调用被拒绝且不执行', async () => {
  configureAi();
  const calls = Array.from({ length: 13 }, (_, index) => toolCall(`call_${index}`));
  let requests = 0;
  globalThis.fetch = async () => {
    requests += 1;
    if (requests === 1) return toolRound(calls);
    return stopRound('已根据现有结果收尾。');
  };

  const result = await runAiChat({
    messages: [{ role: 'user', content: '连续查询资源' }],
    task: 'chat',
  });

  assert.equal(result.budget.stopReason, 'tool_calls');
  assert.equal(result.budget.toolCalls, 12);
  assert.equal(result.steps.filter((step) => step.name === 'list_resources').length, 12);
  assert.match(result.reply, /已完成：/);
  assert.match(result.reply, /未完成：工具调用次数已达上限/);
  assert.match(result.reply, /建议下一步：/);
});

test('generate_source 使用 16/30 预算，fetch_raw 结果上限为 64k', async () => {
  configureAi();
  process.env.SUB_DECK_AI_PROXY_TIMEOUT_CONFIRMED = '1';
  let requests = 0;
  globalThis.fetch = async () => {
    requests += 1;
    if (requests === 1) {
      return toolRound([
        toolCall('call_1', 'read_resource_content', { resource_id: 1 }),
        toolCall('call_2', 'list_resources'),
      ]);
    }
    return stopRound('生成完成。');
  };

  const result = await runAiChat({
    messages: [{ role: 'user', content: '生成一份 TVBox 源' }],
    task: 'generate_source',
    desiredKind: 'tvbox_json',
  });

  assert.equal(result.budget.task, 'generate_source');
  assert.equal(result.budget.maxRounds, 16);
  assert.equal(result.budget.maxToolCalls, 30);
  assert.equal(result.budget.budgetMs, 300_000);
  assert.equal(result.budget.toolResultChars, 32_000);
  assert.equal(result.budget.stopReason, 'completed');
  assert.doesNotMatch(result.reply, /未完成：/);
});

test('旧模型不支持 tools 时回退旧协议，并标记 legacy_fallback', async () => {
  configureAi();
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    if (calls === 1) {
      return jsonResponse({ error: { message: 'tools is not supported by this model' } }, 400);
    }
    return jsonResponse({
      choices: [
        {
          finish_reason: 'stop',
          message: {
            role: 'assistant',
            content: JSON.stringify({ reply: '旧协议结果', proposal: null, new_resource: null }),
          },
        },
      ],
    });
  };

  const result = await runAiChat({
    messages: [{ role: 'user', content: '你好' }],
    task: 'diagnose',
  });

  assert.equal(result.budget.task, 'diagnose');
  assert.equal(result.budget.stopReason, 'legacy_fallback');
  assert.equal(result.reply, '旧协议结果');
});
