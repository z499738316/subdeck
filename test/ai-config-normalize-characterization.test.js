/*
 * normalizeAiModelConfig 特征测试（S4-4）：拆分前锁定 AI 模型配置归一化
 * （含未导出的 normalizeAiPricing / normalizeAiTypeConfig）的完整返回值。
 *
 * - 只 import base（fea639f）上已有的 src/resources.js、src/shared/ai/protocol/index.js
 *   与 Node 内置模块，保证同一文件能在拆分前后跑通；不联网、不依赖进程 TZ。
 * - 期望值 test/fixtures/ai-config-normalize-characterization.json 由 base 实现生成，本文件
 *   不提供重新生成开关；每组同时做 deepStrictEqual 与编码字符串比较（锁住 key 顺序、
 *   undefined 键是否存在）。AI 多模型 P1a 扩展 value.models 并给模型名错误补
 *   ai.models.<i>.model 的 errorDetails；2026-11-26 契约后资源级 capabilities/typeConfig
 *   新保存忽略（只保留 existing 读取回退，旧行 upstream/capabilities/typeConfig 不落库），
 *   期望文件随契约同步更新。
 * - 另附手写语义断言：上游密钥矩阵、密钥不进错误/警告、错误顺序、价格错误的
 *   errorDetails 归属、模型名控制字符码点集、existing 不被修改、原型不被污染。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { CONTROL_CODES } from './fixtures/ai-config-normalize-cases-b.js';
import { MODEL_TYPES } from './fixtures/ai-config-normalize-cases.js';
import { ALL_CASES, computeAll, decode, encode } from './fixtures/ai-config-normalize-run.js';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-s44char-'));
process.env.DATA_DIR = dataDir;

const { normalizeAiModelConfig, normalizeResourceInput } = await import('../src/resources.js');
const { AI_MODEL_TYPES } = await import('../src/shared/ai/protocol/index.js');

test.after(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const fixturePath = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'fixtures',
  'ai-config-normalize-characterization.json',
);
const EXPECTED = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
const RESULTS = computeAll(normalizeAiModelConfig);
const CASES = new Map(ALL_CASES.map((item) => [item.id, item]));
const VALUE_KEYS = [
  'protocol',
  'endpoints',
  'baseUrl',
  'model',
  // AI 多模型 P1a：value.models 为原始条目数组，快照随契约扩展同步更新。
  'models',
  'modelType',
  'capabilities',
  'typeConfig',
  'limits',
  'auth',
  'thinkingPolicy',
  'allowPrivate',
  'apiKey',
  'clearKey',
  'pricing',
];
const KEY_MARK = 'sk-s44';
const CONTROL_MESSAGE = '模型名称不能包含换行或控制字符';

const result = (id) => RESULTS.get(id).result;
const idsWith = (prefix) => [...RESULTS.keys()].filter((id) => id.startsWith(prefix));

test('用例矩阵与期望文件一一对应，8 类模型全覆盖', () => {
  const ids = ALL_CASES.map((item) => item.id);
  assert.equal(new Set(ids).size, ids.length, '用例 id 不得重复');
  assert.deepEqual([...ids].sort(), Object.keys(EXPECTED).sort());
  assert.deepEqual([...MODEL_TYPES].sort(), [...AI_MODEL_TYPES].sort());
  for (const type of AI_MODEL_TYPES) {
    for (const suffix of ['new', 'min', 'existing', 'existing-partial']) {
      assert.ok(RESULTS.has(`M-${type}-${suffix}`), `${type} ${suffix}`);
    }
  }
});

test('全矩阵快照：errors / errorDetails / warnings / value 完整一致', () => {
  for (const [id, item] of RESULTS) {
    assert.ok(EXPECTED[id], `${id} 缺少期望值`);
    assert.deepStrictEqual(item.result, decode(EXPECTED[id]), id);
    assert.equal(encode(item.result), EXPECTED[id], `${id} 字段顺序`);
  }
});

test('结果形状固定：四个键、value 键序固定且 apiKey 键始终存在', () => {
  for (const [id, item] of RESULTS) {
    assert.deepEqual(Object.keys(item.result), ['errors', 'errorDetails', 'warnings', 'value'], id);
    assert.deepEqual(Object.keys(item.result.value), VALUE_KEYS, id);
    assert.ok(Object.hasOwn(item.result.value, 'apiKey'), id);
  }
});

test('existing 不被修改，Object.prototype 不被污染', () => {
  for (const [id, item] of RESULTS) {
    assert.equal(item.existingAfter, item.existingBefore, `${id} 修改了 existing`);
  }
  assert.equal(Object.prototype.maxImages, undefined);
  assert.equal({}.provider, undefined);
  assert.equal(Object.getPrototypeOf({}), Object.prototype);
});

function expectedApiKey(input) {
  const submitted = String(input.apiKey ?? '').trim();
  if (input.auth === 'none' || input.clearKey || !submitted) return undefined;
  return submitted;
}

test('上游密钥矩阵：apiKey 只在 auto 且提交时等于提交值，clearKey 原样', () => {
  const ids = idsWith('K-');
  assert.equal(ids.length, 144);
  for (const id of ids) {
    const { input, existing, opts } = CASES.get(id);
    const { value, errors, warnings } = result(id);
    assert.equal(value.apiKey, expectedApiKey(input), id);
    assert.equal(value.clearKey, Boolean(input.clearKey), id);
    const submitted = String(input.apiKey ?? '').trim();
    const missing = input.auth !== 'none' && !input.clearKey && !submitted;
    const needKey = missing && !existing?.hasKey && opts.requireKey;
    assert.equal(errors.includes('请填写 API Key，或勾选「上游不需要鉴权」'), needKey, id);
    const clearInAuto = input.auth !== 'none' && Boolean(input.clearKey);
    assert.equal(errors.includes('清除 API Key 前请先勾选「上游不需要鉴权」'), clearInAuto, id);
    const unusedWarn = input.auth === 'none' && Boolean(submitted) && !input.clearKey;
    assert.equal(
      warnings.includes('当前选择「上游不需要鉴权」，填写的 API Key 不会被使用'),
      unusedWarn,
      id,
    );
  }
});

test('密钥不进 errors / errorDetails / warnings；value 只在提交时带 key', () => {
  for (const [id, item] of RESULTS) {
    const { errors, errorDetails, warnings, value } = item.result;
    assert.ok(!JSON.stringify({ errors, errorDetails, warnings }).includes(KEY_MARK), id);
    const submitted = CASES.get(id).input?.apiKey;
    if (value.apiKey !== undefined) assert.equal(value.apiKey, String(submitted).trim(), id);
  }
  assert.ok(result('K-auto-long-keep-none-req').errors.includes('API Key 不能超过 4096 个字符'));
  assert.ok(result('K-auto-spaced-keep-none-req').errors.includes('API Key 不能包含空白字符'));
});

test('错误顺序：端点→地址→名称→thinking→计费→类型类→API Key', () => {
  const { errors } = result('O-everything');
  const order = [
    '端点路径不能以 // 开头',
    '接口地址只支持 http/https',
    '模型名称不能为空',
    '未知的 thinking 策略',
    '对话模型不支持按单位计费，请使用按量、按次或表达式',
    '输入价格不能为负数',
    '单位价格请输入半角数字，例如 2 或 0.5',
    '不能同时保存并清除 API Key',
  ];
  const positions = order.map((message) => errors.indexOf(message));
  assert.ok(
    positions.every((index) => index >= 0),
    JSON.stringify(positions),
  );
  assert.deepEqual(
    [...positions].sort((a, b) => a - b),
    positions,
  );
  const second = result('O-type-before-budget').errors;
  assert.equal(second[0], '单位数量必须是大于 0 的整数');
  assert.ok(
    second.indexOf('倍率不能为负数') < second.indexOf('请填写 API Key，或勾选「上游不需要鉴权」'),
  );
});

test('价格类错误只进 errors，单位价格同时进 errorDetails', () => {
  for (const id of idsWith('N-input-')) {
    const { errors, errorDetails } = result(id);
    assert.ok(!errorDetails.some((item) => item.field === 'ai.pricing.input'), id);
    if (errors.length) assert.equal(errorDetails.length, 0, id);
  }
  for (const id of idsWith('N-unitprice-')) {
    const { errors, errorDetails } = result(id);
    const detail = errorDetails.filter((item) => item.field === 'ai.pricing.unitPrice');
    assert.deepEqual(
      detail.map((item) => item.message),
      errors,
      id,
    );
  }
  assert.equal(result('N-input-blank').value.pricing.input, 0);
  assert.equal(result('N-multiplier-blank').value.pricing.multiplier, 1);
  assert.deepEqual(result('N-input-nan').errors, ['输入价格请输入半角数字，例如 2 或 0.5']);
  assert.deepEqual(result('N-input-num-tiny').errors, ['输入价格不支持科学计数法']);
});

test('模型名称控制字符：拒绝集合 = C0 + DEL（与 control-char-validation 同一定义）', () => {
  const isC0OrDel = (code) => code < 0x20 || code === 0x7f;
  const rejected = CONTROL_CODES.filter((code) => {
    const id = `C-${code.toString(16).padStart(4, '0')}`;
    return result(id).errors.includes(CONTROL_MESSAGE);
  });
  assert.deepEqual(rejected, CONTROL_CODES.filter(isC0OrDel));
  assert.equal(rejected.length, 33);
});

test('validatePricing:false 回落 existing，提交的计费内容被忽略', () => {
  const { errors, value } = result('P-validate-false');
  assert.deepEqual(errors, []);
  assert.equal(value.pricing.mode, 'per_request');
  assert.equal(value.pricing.input, 1);
  assert.equal(result('P-validate-false-new').value.pricing.input, 0);
});

test('经 normalizeResourceInput 的 ai_model 新建与更新与直接调用一致', () => {
  const input = {
    kind: 'ai_model',
    name: 's44c ai',
    slug: 's44c-ai-model',
    ai: CASES.get('M-tts-new').input,
  };
  const created = normalizeResourceInput(input, null);
  assert.deepEqual(created.errors, []);
  assert.equal(encode(created.value.ai), encode(result('M-tts-new').value));
  const existing = { kind: 'ai_model', name: 's44c ai', slug: 's44c-ai-model', enabled: true };
  // 资源级旧 capabilities/typeConfig 只作为读取回退：existing 有值时保留，不因提交而改写。
  existing.ai = {
    ...created.value.ai,
    apiKey: undefined,
    hasKey: true,
    capabilities: ['text'],
    typeConfig: { provider: 'openai' },
  };
  const updated = normalizeResourceInput({ ai: { model: 'renamed' } }, existing);
  assert.deepEqual(updated.errors, []);
  assert.equal(updated.value.ai.apiKey, undefined);
  assert.equal(updated.value.ai.model, 'renamed');
  assert.equal(updated.value.ai.typeConfig.provider, 'openai');
  assert.deepEqual(updated.value.ai.capabilities, ['text']);
});

test('资源级 capabilities/typeConfig：新保存忽略提交值，existing 保留为读取回退', () => {
  const created = normalizeAiModelConfig({
    modelType: 'chat',
    baseUrl: 'https://api.example.test/v1',
    model: 's44-ai-ignore',
    apiKey: 'sk-s44-fake-ignore',
    capabilities: ['text', 'nope'],
    typeConfig: { provider: 'openai' },
  });
  assert.deepEqual(created.errors, []);
  assert.deepEqual(created.value.capabilities, []);
  assert.deepEqual(created.value.typeConfig, {});

  const existing = {
    protocol: 'openai',
    baseUrl: 'https://api.example.test/v1',
    endpoints: [{ name: 'Chat', type: 'openai', path: '/v1/chat/completions', method: 'POST' }],
    model: 's44-ai-old',
    modelType: 'chat',
    capabilities: ['text', 'vision'],
    typeConfig: { provider: 'minimax' },
    hasKey: true,
  };
  const kept = normalizeAiModelConfig({ model: 's44-ai-new' }, existing);
  assert.deepEqual(kept.errors, []);
  assert.deepEqual(kept.value.capabilities, ['text', 'vision']);
  assert.deepEqual(kept.value.typeConfig, { provider: 'minimax' });
  // 行内旧 upstream/capabilities/typeConfig 不再落库。
  const row = kept.value.models[0];
  assert.equal(Object.hasOwn(row, 'upstream'), false);
  assert.equal(Object.hasOwn(row, 'capabilities'), false);
  assert.equal(Object.hasOwn(row, 'typeConfig'), false);
  assert.deepEqual(row.mappings, ['s44-ai-new']);
});
