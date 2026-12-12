// aggregates / aggregate_versions / aggregate_tvbox_cache 的脱敏。
import { sha1Hex } from './crypto.ts';
import { mapName, mapSecret, sanitizeUrl } from './deterministic.ts';
import type { SanitizerContext } from './json-sanitize.ts';
import { sanitizeJsonValue } from './json-sanitize.ts';
import {
  mapKnownNameColumn,
  mapNameColumn,
  newOutput,
  parseJson,
  setColumn,
} from './mask-helpers.ts';
import type { MaskOutput } from './mask-helpers.ts';
import { sanitizeTvboxJson, tvboxSignature } from './mask-content.ts';

const PROFILE_DEFAULT_TEST_URL = 'https://www.gstatic.com/generate_204';
const PROFILE_DEFAULT_FINAL = 'PROXY';
const PROFILE_DEFAULT_SETTINGS = {
  'mixed-port': 7890,
  'allow-lan': false,
  mode: 'rule',
  'log-level': 'info',
  ipv6: false,
  'unified-delay': true,
  'tcp-concurrent': true,
};
const BUILTIN_NAMES = new Set(['DIRECT', 'REJECT']);

type JsonObject = Record<string, unknown>;

export interface AggregateConsistency {
  mapKnownName(value: unknown, seed?: string): string;
  hasSubscription(name: unknown): boolean;
  subscriptionName(name: unknown, seed?: unknown): string;
  mapKnownSlug(value: unknown, seed?: unknown): string;
  aggregateToken(row: unknown): string;
  aggregateKind(id: unknown): string;
}

export interface AggregateMaskContext extends SanitizerContext {
  consistency: AggregateConsistency;
  bumpClass(name: string): void;
  encrypt(plain: unknown): string;
  note(table: string, message: string): void;
  allowedClear(name: string): void;
}

// 外部 config JSON 边界：对象形状由运行期判断，类型层只做键读取。
function asRecord(value: unknown): JsonObject {
  return value as JsonObject;
}

function mapProfileGroups(groups: unknown, row: JsonObject, ctx: AggregateMaskContext): unknown {
  const list: unknown[] = Array.isArray(groups) ? groups : [];
  const nameMap = new Map<string, string>();
  list.forEach((group, index) => {
    if (!group || typeof group !== 'object') return;
    const record = asRecord(group);
    const original = String(record.name ?? '');
    if (record.builtin === true || BUILTIN_NAMES.has(original)) return;
    nameMap.set(original, mapName(`profile-group:${row.id}:${index}`, original.length));
  });
  const mapMember = (member: unknown, index: number, memberIndex: number): unknown => {
    const seed = `profile-member:${row.id}:${index}:${memberIndex}`;
    if (typeof member === 'string') {
      if (BUILTIN_NAMES.has(member)) return member;
      if (nameMap.has(member)) return nameMap.get(member);
      if (ctx.consistency.hasSubscription(member)) {
        return ctx.consistency.subscriptionName(member);
      }
      return mapName(seed, member.length);
    }
    if (!member || typeof member !== 'object') return member;
    const record = asRecord(member);
    const name = String(record.name ?? '');
    if (record.type === 'builtin') {
      return { ...record, name: BUILTIN_NAMES.has(name) ? name : 'DIRECT' };
    }
    if (record.type === 'group') {
      return { ...record, name: nameMap.get(name) || mapName(seed, name.length) };
    }
    if (record.type === 'subscription') {
      return { ...record, name: ctx.consistency.subscriptionName(name) };
    }
    return { ...record, name: mapName(seed, name.length) };
  };
  return list.map((group, index) => {
    if (!group || typeof group !== 'object') return group;
    const record = asRecord(group);
    const original = String(record.name ?? '');
    const builtin = record.builtin === true || BUILTIN_NAMES.has(original);
    const name = builtin ? original : nameMap.get(original) || original;
    return {
      ...record,
      name,
      testUrl: record.testUrl
        ? sanitizeUrl(record.testUrl, `profile-test-url:${row.id}:${index}`)
        : record.testUrl,
      members: Array.isArray(record.members)
        ? record.members.map((member, memberIndex) => mapMember(member, index, memberIndex))
        : record.members,
    };
  });
}

function maskProfileConfig(
  config: JsonObject,
  row: JsonObject,
  ctx: AggregateMaskContext,
): JsonObject {
  const groups = mapProfileGroups(config.groups, row, ctx);
  const groupNameMap = new Map<string, string>();
  if (Array.isArray(config.groups) && Array.isArray(groups)) {
    config.groups.forEach((group, index) => {
      if (!group || typeof group !== 'object') return;
      const record = asRecord(group);
      const original = String(record.name ?? '');
      const mapped = String(groups[index]?.name ?? '');
      if (original && mapped) groupNameMap.set(original, mapped);
    });
  }
  const subscriptions = Array.isArray(config.subscriptions)
    ? config.subscriptions.map((entry) => {
        if (typeof entry === 'string') return ctx.consistency.subscriptionName(entry);
        if (entry && typeof entry === 'object') {
          return {
            ...asRecord(entry),
            name: ctx.consistency.subscriptionName(asRecord(entry).name),
          };
        }
        return entry;
      })
    : config.subscriptions;
  const rules = Array.isArray(config.rules)
    ? config.rules.map((entry, index) => {
        if (!entry || typeof entry !== 'object') return entry;
        const record = asRecord(entry);
        return {
          ...record,
          name: ctx.consistency.mapKnownName(record.name, `profile-rule:${row.id}:${index}`),
        };
      })
    : config.rules;
  let final = String(config.final ?? '');
  if (final && !BUILTIN_NAMES.has(final)) {
    final = groupNameMap.get(final) || mapName(`profile-final:${row.id}`, final.length);
  }
  return { ...config, subscriptions, rules, groups, final };
}

function maskSubstoreConfig(
  config: JsonObject,
  row: JsonObject,
  ctx: AggregateMaskContext,
): JsonObject {
  if (!Array.isArray(config.subscriptions)) return config;
  return {
    ...config,
    subscriptions: config.subscriptions.map((name, index) =>
      ctx.consistency.subscriptionName(name, `aggregate-subscription:${row.id}:${index}`),
    ),
  };
}

function sanitizeJsonColumn(
  row: JsonObject,
  out: MaskOutput,
  column: string,
  ctx: AggregateMaskContext,
): boolean {
  const raw = String(row[column] ?? '');
  if (!raw) return true;
  const parsed = parseJson(raw);
  if (parsed === null || parsed === undefined) {
    setColumn(row, out, column, '{}', 'C');
    ctx.note('aggregates', `${column} 解析失败，已替换为 {}`);
    ctx.allowedClear(`aggregates.${column}`);
    return false;
  }
  setColumn(
    row,
    out,
    column,
    JSON.stringify(sanitizeJsonValue(parsed, `aggregate-${column}:${row.id}`, ctx)),
    'S',
  );
  return true;
}

function sanitizeConfig(
  row: JsonObject,
  ctx: AggregateMaskContext,
): { value: string; parsed: boolean } {
  const raw = String(row.config ?? '');
  const parsed = parseJson(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    ctx.note('aggregates', 'config 解析失败，已替换为 {}');
    ctx.allowedClear('aggregates.config');
    return { value: '{}', parsed: false };
  }
  const kind = String(row.kind || 'substore');
  const next =
    kind === 'profile'
      ? maskProfileConfig(asRecord(parsed), row, ctx)
      : kind === 'substore'
        ? maskSubstoreConfig(asRecord(parsed), row, ctx)
        : sanitizeJsonValue(parsed, `aggregate-config:${row.id}`, ctx);
  return { value: JSON.stringify(next), parsed: true };
}

export function maskAggregates(row: JsonObject, ctx: AggregateMaskContext): MaskOutput {
  const out = newOutput();
  setColumn(
    row,
    out,
    'slug',
    ctx.consistency.mapKnownSlug(row.slug, `aggregate-slug:${row.id}`),
    'M',
  );
  mapNameColumn(row, out, 'name', `aggregate-name:${row.id}`, ctx);
  mapKnownNameColumn(row, out, 'collection', `aggregate-collection:${row.id}`, ctx);
  if (row.access_token) {
    ctx.bumpClass('plaintext_token');
    setColumn(row, out, 'access_token', ctx.consistency.aggregateToken(row), 'S');
  }
  const config = sanitizeConfig(row, ctx);
  setColumn(row, out, 'config', config.value, config.parsed ? 'M/S' : 'C');
  sanitizeJsonColumn(row, out, 'rule_policies', ctx);
  sanitizeJsonColumn(row, out, 'options', ctx);
  if (row.cached_content !== null && row.cached_content !== undefined) {
    setColumn(row, out, 'cached_content', null, 'C');
    ctx.allowedClear('aggregates.cached_content');
  }
  if (row.cached_at !== null && row.cached_at !== undefined) {
    setColumn(row, out, 'cached_at', null, 'C');
    ctx.allowedClear('aggregates.cached_at');
  }
  return out;
}

export function profileVersionText(config: unknown): string {
  const normalized: JsonObject =
    config && typeof config === 'object' && !Array.isArray(config) ? asRecord(config) : {};
  const safe = {
    subscriptions: Array.isArray(normalized.subscriptions)
      ? normalized.subscriptions.map((item) => ({
          name: String(item?.name || ''),
          interval: Number(item?.interval) || 3600,
        }))
      : [],
    rules: Array.isArray(normalized.rules)
      ? normalized.rules.map((item) => ({
          type: item?.type === 'aggregate' ? 'aggregate' : 'resource',
          id: Number(item?.id) || 0,
          name: String(item?.name || ''),
          interval: Number(item?.interval) || 86400,
        }))
      : [],
    groups: Array.isArray(normalized.groups)
      ? normalized.groups.map((group) => ({
          name: String(group?.name || ''),
          type: String(group?.type || 'select'),
          builtin: Boolean(group?.builtin),
          members: Array.isArray(group?.members)
            ? group.members.map((member: unknown) => ({
                type: String(asRecord(member)?.type || ''),
                name: String(asRecord(member)?.name || ''),
              }))
            : [],
          testUrl: String(group?.testUrl || PROFILE_DEFAULT_TEST_URL),
          interval: Number(group?.interval) || 300,
        }))
      : [],
    settings: { ...PROFILE_DEFAULT_SETTINGS, ...asRecord(normalized.settings || {}) },
    final: String(normalized.final || PROFILE_DEFAULT_FINAL),
  };
  return `${JSON.stringify(safe, null, 2)}\n`;
}

export function maskAggregateVersions(row: JsonObject, ctx: AggregateMaskContext): MaskOutput {
  const out = newOutput();
  const raw = String(row.config_json ?? '');
  const parsed = parseJson(raw);
  const kind = ctx.consistency.aggregateKind(row.aggregate_id);
  let sanitized;
  let parsedOk = true;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    sanitized = '{}';
    parsedOk = false;
    ctx.note('aggregate_versions', 'config_json 解析失败，已替换为 {}');
    ctx.allowedClear('aggregate_versions.config_json');
  } else {
    const next =
      kind === 'profile'
        ? maskProfileConfig(asRecord(parsed), row, ctx)
        : sanitizeJsonValue(parsed, `aggregate-version:${row.id}`, ctx);
    sanitized = JSON.stringify(next);
  }
  setColumn(row, out, 'config_json', sanitized, parsedOk ? 'M/S' : 'C');
  const text = profileVersionText(parsed && typeof parsed === 'object' ? parseJson(sanitized) : {});
  setColumn(row, out, 'content_bytes', Buffer.byteLength(text, 'utf8'), 'R');
  setColumn(row, out, 'content_hash', sha1Hex(text), 'R');
  if (row.actor) setColumn(row, out, 'actor', mapSecret(`aggregate-actor:${row.id}`, 'actor'), 'M');
  return out;
}

export function maskAggregateTvboxCache(row: JsonObject, ctx: AggregateMaskContext): MaskOutput {
  const out = newOutput();
  const raw = String(row.content ?? '');
  const result = sanitizeTvboxJson(raw, `aggregate-tvbox-cache:${row.aggregate_id}`, ctx);
  setColumn(row, out, 'content', result.value, result.parsed ? 'M/S' : 'C');
  if (!result.parsed) {
    ctx.note('aggregate_tvbox_cache', 'content 解析失败，已替换为最小 JSON');
    ctx.allowedClear('aggregate_tvbox_cache.content');
  }
  setColumn(row, out, 'signature', tvboxSignature(result.value), 'R');
  if (row.last_error) {
    setColumn(row, out, 'last_error', '', 'C');
    ctx.allowedClear('aggregate_tvbox_cache.last_error');
  }
  return out;
}
