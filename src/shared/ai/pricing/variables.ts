import type { AiHolidayCalendar, AiUsageRow } from '../../../types/ai.js';
import {
  BUILTIN_HOLIDAY_CALENDAR,
  parseBeijingTime,
  resolveHolidayDay,
} from '../holidays/index.js';
import { AI_BILLING_UNIT_INFO } from '../protocol/index.js';

export function normalizeBillingProtocol(protocol: unknown, path: unknown): 'openai' | 'anthropic' {
  const value = String(protocol || '')
    .trim()
    .toLowerCase();
  if (value === 'openai' || value === 'anthropic') return value;
  const pathText = String(path || '');
  if (/\/v1\/chat\/completions/.test(pathText) || /\/v1\/responses/.test(pathText)) {
    return 'openai';
  }
  return 'anthropic';
}

export function billableInputTokens({
  input,
  cacheRead,
  protocol,
  path,
}: { input?: unknown; cacheRead?: unknown; protocol?: unknown; path?: unknown } = {}): number {
  const inputTokens = Math.max(0, Number(input) || 0);
  const cacheReadTokens = Math.max(0, Number(cacheRead) || 0);
  return normalizeBillingProtocol(protocol, path) === 'openai'
    ? Math.max(0, inputTokens - cacheReadTokens)
    : inputTokens;
}

function unitQuantity(value: unknown, { integer = false }: { integer?: boolean } = {}): number {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return 0;
  return integer ? Math.floor(number) : number;
}

/**
 * 单位用量既可能来自 `usage.units`（网关 detail），也可能直接平铺在 usage 上
 * （日志按行重建表达式变量时）。tokens 单位沿用计费输入 token 口径。
 */
function unitUsageOf(usage: AiUsageRow = {}, billableInput = 0, output = 0) {
  // 边界：units 来自 JSON，先经对象判定；其字段与平铺用量同形，读取时仍逐项
  // 用 Number/Number.isFinite/Math.floor 归一，类型断言只描述读取形状。
  const source =
    usage.units && typeof usage.units === 'object' && !Array.isArray(usage.units)
      ? (usage.units as Record<string, unknown>)
      : usage;
  const characters = unitQuantity(source.characters, { integer: true });
  const audioSeconds = unitQuantity(
    source.audio_seconds === undefined ? source.audioSeconds : source.audio_seconds,
  );
  const images = unitQuantity(source.images, { integer: true });
  const videoSeconds = unitQuantity(
    source.video_seconds === undefined ? source.videoSeconds : source.video_seconds,
  );
  const requests = unitQuantity(source.requests, { integer: true });
  const billingUnit = String(usage.billingUnit || usage.unit || '').trim();
  const info = Object.hasOwn(AI_BILLING_UNIT_INFO, billingUnit)
    ? AI_BILLING_UNIT_INFO[billingUnit]
    : null;
  let units = 0;
  if (usage.billingUnits !== undefined && usage.billingUnits !== null) {
    units = unitQuantity(usage.billingUnits);
  } else if (info) {
    const sourceTokens = unitQuantity(source.tokens);
    units =
      info.metric === 'tokens'
        ? sourceTokens > 0
          ? sourceTokens
          : billableInput + output
        : unitQuantity(source[info.counter] ?? source[info.metric]);
  }
  return { characters, audioSeconds, images, videoSeconds, requests, units };
}

/**
 * 构造单请求表达式变量。createdAt 是访问日志 created_at（ISO UTC）；
 * 所有时间字段固定按 Asia/Shanghai 解释。
 */
export function buildRequestVariables(
  usage: AiUsageRow = {},
  createdAt: unknown,
  calendar: AiHolidayCalendar = BUILTIN_HOLIDAY_CALENDAR,
) {
  const input = Math.max(0, Number(usage.input) || 0);
  const output = Math.max(0, Number(usage.output) || 0);
  const cacheRead = Math.max(0, Number(usage.cacheRead) || 0);
  const cacheWrite = Math.max(0, Number(usage.cacheWrite) || 0);
  const protocol = normalizeBillingProtocol(usage.protocol, usage.path);
  const billableInput = billableInputTokens({
    input,
    cacheRead,
    protocol,
    path: usage.path,
  });
  const unitUsage = unitUsageOf(usage, billableInput, output);
  const parts = parseBeijingTime(createdAt);
  const day = resolveHolidayDay(calendar, parts);
  const variables = {
    p: billableInput / 1_000_000,
    c: output / 1_000_000,
    cr: cacheRead / 1_000_000,
    cc: cacheWrite / 1_000_000,
    // len 是完整输入（未命中 + 缓存读 + 缓存写），OpenAI 的缓存命中只算一次。
    len: billableInput + cacheRead + cacheWrite,
    chars: unitUsage.characters,
    audioSeconds: unitUsage.audioSeconds,
    images: unitUsage.images,
    videoSeconds: unitUsage.videoSeconds,
    units: unitUsage.units,
    requests: unitUsage.requests,
    hour: parts.hour,
    minute: parts.minute,
    weekday: parts.weekday,
    month: parts.month,
    day: parts.day,
    date: parts.date,
    holiday: day.holiday,
    workday: day.workday,
  };
  return {
    variables,
    parts,
    billableInput,
    cacheRead,
    cacheWrite,
    protocol,
    holiday: day.holiday,
    workday: day.workday,
    missingYear: day.missingYear,
  };
}
