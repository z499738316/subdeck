import type { TrafficResponse } from '@/lib/contracts/generated';
import type { JsonObject } from '@/lib/types';
import { num, optNumber, record, records, text } from './logs-util';

export interface TrafficTotals {
  requests: number;
  bytes: number;
  errors: number;
  targets: number;
  aiRequests: number;
}

export interface TrafficPoint {
  label: string;
  requests: number;
  bytes: number;
  errors: number;
}

export interface TrafficKind {
  kind: string;
  requests: number;
  bytes: number;
  errors: number;
}

export interface TrafficVariant {
  kind: string;
  variant: string;
  requests: number;
  bytes: number;
}

export interface TrafficTarget {
  kind: string;
  targetType: string;
  targetId: number | null;
  targetName: string;
  slug: string;
  requests: number;
  bytes: number;
  errors: number;
  lastAt: string;
}

export interface AiTokenTotals {
  input: number;
  billableInput: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
}

export interface AiUnitTotals {
  characters: number;
  audioSeconds: number;
  images: number;
  videoSeconds: number;
  requests: number;
  estimatedRequests: number;
  costUnknownRequests: number;
}

export interface AiSeriesPoint {
  label: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
}

export interface AiChannel {
  channel: string;
  model: string;
  modelType: string;
  requests: number;
  billableRequests: number;
  inputTokens: number;
  billableInputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  errors: number;
  avgFirstByteMs: number;
  streamRequests: number;
  billingMode: string;
  estimatedCost: number | null;
  costStatus: string;
  costMessage: string;
  costPartial: boolean;
}

export interface AiAccessChannel {
  channelKey: string;
  channel: string;
  model: string;
  requests: number;
}

export interface AiAggregate {
  aggregateKey: string;
  aggregate: string;
  aggregateId: number | null;
  requests: number;
  errors: number;
  totalTokens: number;
  estimatedCost: number | null;
  costStatus: string;
  costPartial: boolean;
  costEvaluatedRequests: number;
  costUnknownRequests: number;
  lastAt: string;
}

export interface HolidayInfo {
  year: number;
  source: string;
  sourceLabel: string;
  status: string;
}

export interface TrafficAi {
  requests: number;
  billableRequests: number;
  countRequests: number;
  errors: number;
  tokens: AiTokenTotals;
  streamRequests: number;
  streamRatio: number;
  units: AiUnitTotals;
  avgFirstByteMs: number;
  channels: AiChannel[];
  accessChannels: AiAccessChannel[];
  unattributedRequests: number;
  aggregates: AiAggregate[];
  unattributedAggregateRequests: number;
  costStatus: string;
  estimatedCost: number | null;
  costPartial: boolean;
  holidayData: HolidayInfo[];
  series: AiSeriesPoint[];
}

export interface TrafficData {
  range: string;
  totals: TrafficTotals;
  series: TrafficPoint[];
  kinds: TrafficKind[];
  targets: TrafficTarget[];
  variants: TrafficVariant[];
  ai: TrafficAi;
}

function parseTokens(value: unknown): AiTokenTotals {
  const tokens = record(value);
  return {
    input: num(tokens.input),
    billableInput: num(tokens.billableInput),
    output: num(tokens.output),
    cacheRead: num(tokens.cacheRead),
    cacheWrite: num(tokens.cacheWrite),
    total: num(tokens.total),
  };
}

export function parseUnits(value: unknown): AiUnitTotals {
  const units = record(value);
  return {
    characters: num(units.characters),
    audioSeconds: num(units.audioSeconds),
    images: num(units.images),
    videoSeconds: num(units.videoSeconds),
    requests: num(units.requests),
    estimatedRequests: num(units.estimatedRequests),
    costUnknownRequests: num(units.costUnknownRequests),
  };
}

function parseChannel(value: JsonObject): AiChannel {
  return {
    channel: text(value.channel),
    model: text(value.model),
    modelType: text(value.modelType),
    requests: num(value.requests),
    billableRequests: num(value.billableRequests),
    inputTokens: num(value.inputTokens),
    billableInputTokens: num(value.billableInputTokens),
    outputTokens: num(value.outputTokens),
    cacheReadTokens: num(value.cacheReadTokens),
    cacheWriteTokens: num(value.cacheWriteTokens),
    errors: num(value.errors),
    avgFirstByteMs: num(value.avgFirstByteMs),
    streamRequests: num(value.streamRequests),
    billingMode: text(value.billingMode),
    estimatedCost: optNumber(value.estimatedCost),
    costStatus: text(value.costStatus),
    costMessage: text(value.costMessage),
    costPartial: Boolean(value.costPartial),
  };
}

/* 聚合行的 costStatus 枚举（known/partial/unknown/none）与渠道行不同，解析口径独立。 */
function parseAggregate(value: JsonObject): AiAggregate {
  return {
    aggregateKey: text(value.aggregateKey),
    aggregate: text(value.aggregate),
    aggregateId: optNumber(value.aggregateId),
    requests: num(value.requests),
    errors: num(value.errors),
    totalTokens: num(value.totalTokens),
    estimatedCost: optNumber(value.estimatedCost),
    costStatus: text(value.costStatus),
    costPartial: Boolean(value.costPartial),
    costEvaluatedRequests: num(value.costEvaluatedRequests),
    costUnknownRequests: num(value.costUnknownRequests),
    lastAt: text(value.lastAt),
  };
}

function parseAiSeries(value: unknown): AiSeriesPoint[] {
  return records(value).map((point) => ({
    label: text(point.label),
    input: num(point.input),
    output: num(point.output),
    cacheRead: num(point.cacheRead),
    cacheWrite: num(point.cacheWrite),
    total: num(point.total),
  }));
}

function parseHolidays(value: unknown): HolidayInfo[] {
  return records(value).map((item) => ({
    year: num(item.year),
    source: text(item.source),
    sourceLabel: text(item.sourceLabel),
    status: text(item.status),
  }));
}

function parseTrafficAi(value: JsonObject): TrafficAi {
  return {
    requests: num(value.requests),
    billableRequests: num(value.billableRequests),
    countRequests: num(value.countRequests),
    errors: num(value.errors),
    tokens: parseTokens(value.tokens),
    streamRequests: num(value.streamRequests),
    streamRatio: num(value.streamRatio),
    units: parseUnits(value.units),
    avgFirstByteMs: num(value.avgFirstByteMs),
    channels: records(value.channels).map(parseChannel),
    accessChannels: records(value.accessChannels).map((item) => ({
      channelKey: text(item.channelKey),
      channel: text(item.channel),
      model: text(item.model),
      requests: num(item.requests),
    })),
    unattributedRequests: num(value.unattributedRequests),
    aggregates: records(value.aggregates).map(parseAggregate),
    unattributedAggregateRequests: num(value.unattributedAggregateRequests),
    costStatus: text(value.costStatus),
    estimatedCost: optNumber(value.estimatedCost),
    costPartial: Boolean(value.costPartial),
    holidayData: parseHolidays(value.holidayData),
    series: parseAiSeries(value.series),
  };
}

function parseTrafficTarget(item: JsonObject): TrafficTarget {
  return {
    kind: text(item.kind),
    targetType: text(item.targetType),
    targetId: optNumber(item.targetId),
    targetName: text(item.targetName),
    slug: text(item.slug),
    requests: num(item.requests),
    bytes: num(item.bytes),
    errors: num(item.errors),
    lastAt: text(item.lastAt),
  };
}

export function parseTraffic(raw: TrafficResponse): TrafficData {
  const value = record(raw.data);
  const totals = record(value.totals);
  return {
    range: text(value.range),
    totals: {
      requests: num(totals.requests),
      bytes: num(totals.bytes),
      errors: num(totals.errors),
      targets: num(totals.targets),
      aiRequests: num(totals.aiRequests),
    },
    series: records(value.series).map((point) => ({
      label: text(point.label),
      requests: num(point.requests),
      bytes: num(point.bytes),
      errors: num(point.errors),
    })),
    kinds: records(value.kinds).map((item) => ({
      kind: text(item.kind),
      requests: num(item.requests),
      bytes: num(item.bytes),
      errors: num(item.errors),
    })),
    targets: records(value.targets).map(parseTrafficTarget),
    variants: records(value.variants).map((item) => ({
      kind: text(item.kind),
      variant: text(item.variant),
      requests: num(item.requests),
      bytes: num(item.bytes),
    })),
    ai: parseTrafficAi(record(value.ai)),
  };
}
