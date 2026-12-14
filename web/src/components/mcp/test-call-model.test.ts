import { describe, expect, it } from 'vitest';
import { ApiError } from '@/lib/errors';
import {
  analyzeSchema,
  buildArguments,
  formToJsonText,
  initialFormValues,
  jsonToFormValues,
  parseArgumentsJson,
  validateTimeout,
  type SchemaField,
} from '@/components/mcp/test-call-model';
import {
  errorOutcome,
  formatResult,
  outcomeFromError,
  outcomeFromResponse,
} from '@/components/mcp/test-call-outcome';

const schema = {
  type: 'object',
  required: ['name'],
  properties: {
    name: { type: 'string', title: '名称', description: '对象名' },
    count: { type: 'integer' },
    enabled: { type: 'boolean' },
    tag: { type: 'string', enum: ['a', 'b'] },
    items: { type: 'array' },
    meta: { type: 'object' },
  },
};

const fields: SchemaField[] = analyzeSchema(schema).fields;

describe('test-call schema analysis', () => {
  it('falls back to JSON without a usable object schema', () => {
    expect(analyzeSchema(undefined)).toMatchObject({
      mode: 'json',
      formSupported: false,
      jsonReason: '该工具未提供参数 schema；请用 JSON 手动填写参数对象。',
    });
    expect(analyzeSchema({ type: 'array' }).jsonReason).toContain('不是对象');
    expect(
      analyzeSchema({ type: 'object', properties: { x: { oneOf: [] } } }).jsonReason,
    ).toContain('超出表单能力');
  });

  it('builds form fields, required flags and a JSON template', () => {
    const model = analyzeSchema(schema);
    expect(model.mode).toBe('form');
    expect(model.formSupported).toBe(true);
    expect(model.fields.map((field) => field.key)).toEqual([
      'name',
      'count',
      'enabled',
      'tag',
      'items',
      'meta',
    ]);
    expect(model.fields[0]).toMatchObject({ required: true, label: '名称', type: 'string' });
    expect(model.fields[3].enumValues).toEqual(['a', 'b']);
    expect(model.template).toEqual({ name: '' });
    expect(initialFormValues(model.fields)).toEqual({});
  });

  it('switches to JSON for too many properties', () => {
    const properties = Object.fromEntries(
      Array.from({ length: 13 }, (_, index) => [`p${index}`, { type: 'string' }]),
    );
    expect(analyzeSchema({ type: 'object', properties })).toMatchObject({
      mode: 'json',
      jsonReason: '参数较多（13 个），请使用 JSON 模式填写。',
    });
  });
});

describe('test-call form arguments', () => {
  it('validates required, numeric, integer, enum and JSON fields', () => {
    expect(buildArguments(fields, {}).errors).toEqual({
      name: '该字段为必填项',
    });
    expect(buildArguments(fields, { name: 'x', count: 'abc' }).errors.count).toBe('请输入数字');
    expect(buildArguments(fields, { name: 'x', count: '1.5' }).errors.count).toBe('请输入整数');
    expect(buildArguments(fields, { name: 'x', tag: 'c' }).args.tag).toBe('c');
    expect(buildArguments(fields, { name: 'x', tag: 'b' }).args.tag).toBe('b');
    expect(buildArguments(fields, { name: 'x', items: '[1' }).errors.items).toBe('请输入合法 JSON');
    expect(buildArguments(fields, { name: 'x', items: '{}' }).errors.items).toBe(
      '请输入合法 JSON 数组',
    );
    expect(buildArguments(fields, { name: 'x', meta: '[]' }).errors.meta).toBe(
      '请输入合法 JSON 对象',
    );
  });

  it('omits empty optional fields and round-trips through JSON', () => {
    const values = { name: 'demo', count: '2', enabled: false, items: '[1,2]' };
    expect(buildArguments(fields, values).args).toEqual({
      name: 'demo',
      count: 2,
      enabled: false,
      items: [1, 2],
    });
    const text = formToJsonText(fields, values);
    const parsed = parseArgumentsJson(text);
    expect(parsed.error).toBeUndefined();
    expect(jsonToFormValues(fields, parsed.args ?? {})).toEqual({
      name: 'demo',
      count: '2',
      enabled: false,
      items: '[\n  1,\n  2\n]',
    });
  });
});

describe('test-call JSON and timeout', () => {
  it('distinguishes an empty object from invalid non-object JSON', () => {
    expect(parseArgumentsJson('  ')).toEqual({ args: {} });
    expect(parseArgumentsJson('{}')).toEqual({ args: {} });
    expect(parseArgumentsJson('[]')).toEqual({
      error: '参数必须是 JSON 对象（不能是数组或 null）。',
    });
    expect(parseArgumentsJson('null')).toEqual({
      error: '参数必须是 JSON 对象（不能是数组或 null）。',
    });
    expect(parseArgumentsJson('{oops')).toEqual({ error: '请输入合法 JSON' });
  });

  it('accepts only 1–300 whole seconds', () => {
    expect(validateTimeout(0)).toBe('超时必须是 1–300 秒');
    expect(validateTimeout(301)).toBe('超时必须是 1–300 秒');
    expect(validateTimeout(1.5)).toBe('超时必须是 1–300 秒');
    expect(validateTimeout(1)).toBe('');
    expect(validateTimeout(300)).toBe('');
  });

  it('formats result text without HTML interpretation', () => {
    expect(formatResult(null)).toBe('');
    expect(formatResult('hello')).toBe('hello');
    expect(formatResult({ ok: true })).toBe('{\n  "ok": true\n}');
    expect(formatResult('<img onerror=x>')).toBe('<img onerror=x>');
  });
});

describe('test-call outcomes', () => {
  it('maps backend success, empty and truncated results', () => {
    expect(
      outcomeFromResponse({
        ok: true,
        tool: { name: 'a', originalName: 'a' },
        durationMs: 8,
        result: 0,
        resultChars: 1,
        truncated: false,
      }),
    ).toMatchObject({ kind: 'success', resultText: '0' });
    expect(
      outcomeFromResponse({
        ok: true,
        tool: { name: 'a', originalName: 'a' },
        durationMs: 8,
        result: null,
        resultChars: 0,
        truncated: false,
      }),
    ).toMatchObject({ kind: 'empty' });
    expect(
      outcomeFromResponse({
        ok: true,
        tool: { name: 'a', originalName: 'a' },
        durationMs: 8,
        result: 'x',
        resultChars: 100,
        truncated: true,
      }),
    ).toMatchObject({ kind: 'truncated', detail: '仅显示前 100 字符；完整结果不会保存。' });
  });
});

describe('test-call error outcomes', () => {
  it('maps known error codes and hides raw messages for unsafe codes', () => {
    expect(errorOutcome('timeout', { timeoutSeconds: 30 })).toMatchObject({
      kind: 'timeout',
      title: '调用超时',
      detail: '上游在 30 秒内未返回；可调大超时后重试。',
    });
    expect(errorOutcome('auth_failed')).toMatchObject({
      title: '调用失败',
      detail: '未知错误。',
      errorCode: 'unknown',
    });
    expect(errorOutcome('tool_not_found', { message: '缺失工具 x' })).toMatchObject({
      detail: '缺失工具 x',
    });
    expect(errorOutcome('upstream_error', { message: 'raw upstream body' })).toMatchObject({
      detail: '上游返回错误；详情已脱敏。',
    });
  });

  it('maps HTTP errors without leaking payloads', () => {
    expect(outcomeFromError(new ApiError({ message: 'too large', status: 413 }))).toMatchObject({
      title: '参数过大',
    });
    expect(outcomeFromError(new ApiError({ message: 'expired', status: 401 }))).toMatchObject({
      title: '登录已过期',
    });
    expect(outcomeFromError(new ApiError({ message: 'down', status: 0 }))).toMatchObject({
      errorCode: 'network',
    });
    expect(
      outcomeFromError(
        new ApiError({ message: 'bad', status: 400, data: { error: { code: 'invalid_params' } } }),
      ),
    ).toMatchObject({ errorCode: 'invalid_params' });
    expect(outcomeFromError(new Error('boom'))).toMatchObject({ errorCode: 'unknown' });
  });
});
