/**
 * AI 工具声明：AI 与聚合。
 *
 * 从旧 src/ai-tools.js 原样搬运，文案、参数 schema 与内容保持逐字节等价。
 */
import { clipText } from '../tools/text.js';
import type { AiModelRow } from '../../../types/ai.js';

/** test_ai_model 选择器：row_index 为原始行 index，model 匹配对外名或上游模型名。 */
type TestSelector = { rowIndex?: number; model?: string; error?: string };
export type TestSelection = { rows: AiModelRow[]; matchedModel: string; error?: string };

function selectionError(error: string): TestSelection {
  return { rows: [], matchedModel: '', error };
}

function parseTestSelector(args: unknown): TestSelector {
  const view = (args || {}) as { row_index?: unknown; model?: unknown };
  const index = view.row_index;
  const model = view.model;
  if (index !== undefined && index !== null) {
    if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0) {
      return { error: 'row_index 必须是从 0 开始的整数' };
    }
  }
  if (model !== undefined && model !== null) {
    if (typeof model !== 'string') return { error: 'model 必须是字符串' };
    if (!model.trim()) return { error: 'model 不能为空' };
  }
  return {
    rowIndex: typeof index === 'number' ? index : undefined,
    model: typeof model === 'string' ? model.trim() : undefined,
  };
}

function selectByRowIndex(
  rowIndex: number,
  model: string | undefined,
  rows: AiModelRow[],
): TestSelection {
  const row = rows.find((item) => item.index === rowIndex);
  if (!row) return selectionError(`找不到 row_index 为 ${rowIndex} 的模型行`);
  if (!row.enabled) return selectionError(`模型行 #${rowIndex} 已停用，无法测试`);
  if (model !== undefined && !row.mappings.includes(model) && row.model !== model) {
    const label = clipText(model, 80);
    return selectionError(`模型「${label}」与 row_index=${rowIndex} 指定的模型行不匹配`);
  }
  const matched = model !== undefined && row.mappings.includes(model) ? model : '';
  return { rows: [row], matchedModel: matched };
}

function selectByModel(model: string, rows: AiModelRow[]): TestSelection {
  const matches = rows.filter((row) => row.mappings.includes(model) || row.model === model);
  const label = clipText(model, 80);
  if (!matches.length) return selectionError(`找不到匹配模型「${label}」的模型行`);
  if (matches.length > 1) {
    return selectionError(`模型「${label}」匹配到多行，请改用 row_index 指定`);
  }
  const row = matches[0];
  if (!row.enabled) return selectionError(`模型「${label}」对应的模型行已停用，无法测试`);
  return { rows: [row], matchedModel: row.mappings.includes(model) ? model : '' };
}

export function selectTestRows(args: unknown, rows: AiModelRow[]): TestSelection {
  const selector = parseTestSelector(args);
  if (selector.error) return selectionError(selector.error);
  if (selector.rowIndex !== undefined) {
    return selectByRowIndex(selector.rowIndex, selector.model, rows);
  }
  if (selector.model !== undefined) return selectByModel(selector.model, rows);
  const enabled = rows.filter((row) => row.enabled);
  if (!enabled.length) return selectionError('没有启用的模型行可测试');
  return { rows: enabled, matchedModel: '' };
}

export function rowDisplayModel(row: AiModelRow, matchedModel: string) {
  if (matchedModel && row.mappings.includes(matchedModel)) return matchedModel;
  return row.mappings[0] || row.model;
}

/** test_ai_model 逐端点/逐行/扁平结果类型（供工具 handler 与响应汇总使用）。 */
export type EndpointResult = {
  name: string;
  type: string;
  ok: boolean;
  status: number;
  latencyMs: number;
  error?: string;
  audioBytes?: number;
};
export type RowResult = {
  rowIndex: number;
  model: string;
  mappings: string[];
  upstreamModel: string;
  type: string;
  enabled: boolean;
  supported: boolean;
  ok: boolean;
  latencyMs: number;
  status: number;
  error?: string;
  endpoints: EndpointResult[];
};
export type FlatResult = {
  rowIndex: number;
  upstreamModel: string;
  model: string;
  endpointName: string;
  type: string;
  ok: boolean;
  status: number;
  latencyMs: number;
  error?: string;
  audioBytes?: number;
};
export type UpstreamOutcome = {
  endpoint?: { status: number; latencyMs: number; audioBytes?: number };
  error?: string;
};

function flattenResults(rows: RowResult[]): FlatResult[] {
  return rows.flatMap((row) =>
    row.endpoints.map((endpoint) => ({
      rowIndex: row.rowIndex,
      upstreamModel: row.upstreamModel,
      model: row.model,
      endpointName: endpoint.name,
      type: endpoint.type,
      ok: endpoint.ok,
      status: endpoint.status,
      latencyMs: endpoint.latencyMs,
      ...(endpoint.error ? { error: endpoint.error } : {}),
      ...(endpoint.audioBytes ? { audioBytes: endpoint.audioBytes } : {}),
    })),
  );
}

export function buildTestResponse(summary: Record<string, unknown>, rows: RowResult[]) {
  const results = flattenResults(rows);
  const succeeded = results.filter((item) => item.ok).length;
  const failed = results.length - succeeded;
  const ok = rows.length > 0 && failed === 0 && rows.every((row) => row.ok);
  const firstFailed = results.find((item) => !item.ok);
  const firstError = firstFailed?.error || rows.find((row) => row.error && !row.ok)?.error || '';
  const message = ok
    ? '上游测试通过'
    : succeeded > 0
      ? `部分测试失败（通过 ${succeeded}/${results.length}）`
      : '上游测试失败';
  const response: Record<string, unknown> = {
    ok,
    ...summary,
    message,
    latencyMs: rows.reduce((sum, row) => sum + row.latencyMs, 0),
    status: results.find((item) => item.ok)?.status ?? results[0]?.status ?? 0,
    total: results.length,
    succeeded,
    failed,
    rows,
    results,
  };
  if (!ok) {
    const detail =
      succeeded > 0 ? `部分端点测试失败：${firstError}` : firstError || '全部端点测试失败';
    response.error = clipText(detail, 300);
  }
  return response;
}

export const AI_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'list_aggregates',
      description:
        '列出全部聚合配置（substore、rules、tvbox、book_source、file、ai、profile）的名称、类型、启停、公开路径和引用数量。用于回答“我有哪些聚合”或在诊断 TVBox 多仓、规则聚合、书源订阅、文件聚合、AI 网关前定位目标。不会返回访问密钥或缓存内容。',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_aggregate',
      description:
        '读取一个聚合配置的详细结构：订阅聚合的成员名称、规则聚合引用的规则资源、TVBox 多仓的来源与自定义源、AI 网关的模型成员与切换策略。只读，不返回访问密钥；第三方来源 URL 会脱敏。',
      parameters: {
        type: 'object',
        properties: {
          aggregate_id: { type: 'integer', description: '聚合配置 id' },
          slug: {
            type: 'string',
            description: '聚合公开路径 slug；aggregate_id 和 slug 至少填一个',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'test_ai_model',
      description:
        '对用户已配置的一个 AI 模型资源发起真实上游连通性测试。默认遍历全部启用的模型行及其有效端点（Anthropic / OpenAI / Responses / 非对话等），使用每行真实上游模型名，返回逐行/逐端点的状态、延迟与脱敏错误；可用 row_index 或 model（对外名或上游模型名）只测唯一命中一行。视频行会标注不支持连接测试，停用行不测。只读取已保存的 API Key，不会把密钥返回给模型或写进结果。单次调用可能发起多次上游请求，并受总时间预算限制。诊断 AI 网关失败时使用。',
      parameters: {
        type: 'object',
        properties: {
          resource_id: { type: 'integer', description: 'AI 模型资源 id' },
          slug: { type: 'string', description: 'AI 模型资源 slug；resource_id 和 slug 至少填一个' },
          row_index: {
            type: 'integer',
            minimum: 0,
            description: '可选：只测试指定模型行（从 0 开始的原始行序号，停用行不可测试）',
          },
          model: {
            type: 'string',
            description:
              '可选：按模型名选择唯一命中一行，匹配行的对外名（mappings）或上游模型名（row.model）',
          },
        },
      },
    },
  },
];
