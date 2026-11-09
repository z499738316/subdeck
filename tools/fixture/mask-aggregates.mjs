// aggregates / aggregate_versions / aggregate_tvbox_cache 的脱敏。
import { sha1Hex } from './crypto.mjs';
import { mapName, mapSecret, sanitizeUrl } from './deterministic.mjs';
import { sanitizeJsonValue } from './json-sanitize.mjs';
import {
  mapKnownNameColumn,
  mapNameColumn,
  newOutput,
  parseJson,
  setColumn,
} from './mask-helpers.mjs';
import { sanitizeTvboxJson, tvboxSignature } from './mask-content.mjs';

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

function mapProfileGroups(groups, row, ctx) {
  const list = Array.isArray(groups) ? groups : [];
  const nameMap = new Map();
  list.forEach((group, index) => {
    if (!group || typeof group !== 'object') return;
    const original = String(group.name ?? '');
    if (group.builtin === true || BUILTIN_NAMES.has(original)) return;
    nameMap.set(original, mapName(`profile-group:${row.id}:${index}`, original.length));
  });
  const mapMember = (member, index, memberIndex) => {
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
    const name = String(member.name ?? '');
    if (member.type === 'builtin') {
      return { ...member, name: BUILTIN_NAMES.has(name) ? name : 'DIRECT' };
    }
    if (member.type === 'group') {
      return { ...member, name: nameMap.get(name) || mapName(seed, name.length) };
    }
    if (member.type === 'subscription') {
      return { ...member, name: ctx.consistency.subscriptionName(name) };
    }
    return { ...member, name: mapName(seed, name.length) };
  };
  return list.map((group, index) => {
    if (!group || typeof group !== 'object') return group;
    const original = String(group.name ?? '');
    const builtin = group.builtin === true || BUILTIN_NAMES.has(original);
    const name = builtin ? original : nameMap.get(original) || original;
    return {
      ...group,
      name,
      testUrl: group.testUrl
        ? sanitizeUrl(group.testUrl, `profile-test-url:${row.id}:${index}`)
        : group.testUrl,
      members: Array.isArray(group.members)
        ? group.members.map((member, memberIndex) => mapMember(member, index, memberIndex))
        : group.members,
    };
  });
}

function maskProfileConfig(config, row, ctx) {
  const groups = mapProfileGroups(config.groups, row, ctx);
  const groupNameMap = new Map();
  if (Array.isArray(config.groups) && Array.isArray(groups)) {
    config.groups.forEach((group, index) => {
      if (!group || typeof group !== 'object') return;
      const original = String(group.name ?? '');
      const mapped = String(groups[index]?.name ?? '');
      if (original && mapped) groupNameMap.set(original, mapped);
    });
  }
  const subscriptions = Array.isArray(config.subscriptions)
    ? config.subscriptions.map((entry) => {
        if (typeof entry === 'string') return ctx.consistency.subscriptionName(entry);
        if (entry && typeof entry === 'object') {
          return { ...entry, name: ctx.consistency.subscriptionName(entry.name) };
        }
        return entry;
      })
    : config.subscriptions;
  const rules = Array.isArray(config.rules)
    ? config.rules.map((entry, index) => {
        if (!entry || typeof entry !== 'object') return entry;
        return {
          ...entry,
          name: ctx.consistency.mapKnownName(entry.name, `profile-rule:${row.id}:${index}`),
        };
      })
    : config.rules;
  let final = String(config.final ?? '');
  if (final && !BUILTIN_NAMES.has(final)) {
    final = groupNameMap.get(final) || mapName(`profile-final:${row.id}`, final.length);
  }
  return { ...config, subscriptions, rules, groups, final };
}

function maskSubstoreConfig(config, row, ctx) {
  if (!Array.isArray(config.subscriptions)) return config;
  return {
    ...config,
    subscriptions: config.subscriptions.map((name, index) =>
      ctx.consistency.subscriptionName(name, `aggregate-subscription:${row.id}:${index}`),
    ),
  };
}

function sanitizeJsonColumn(row, out, column, ctx) {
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

function sanitizeConfig(row, ctx) {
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
      ? maskProfileConfig(parsed, row, ctx)
      : kind === 'substore'
        ? maskSubstoreConfig(parsed, row, ctx)
        : sanitizeJsonValue(parsed, `aggregate-config:${row.id}`, ctx);
  return { value: JSON.stringify(next), parsed: true };
}

export function maskAggregates(row, ctx) {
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

export function profileVersionText(config) {
  const normalized = config && typeof config === 'object' && !Array.isArray(config) ? config : {};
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
            ? group.members.map((member) => ({
                type: String(member?.type || ''),
                name: String(member?.name || ''),
              }))
            : [],
          testUrl: String(group?.testUrl || PROFILE_DEFAULT_TEST_URL),
          interval: Number(group?.interval) || 300,
        }))
      : [],
    settings: { ...PROFILE_DEFAULT_SETTINGS, ...(normalized.settings || {}) },
    final: String(normalized.final || PROFILE_DEFAULT_FINAL),
  };
  return `${JSON.stringify(safe, null, 2)}\n`;
}

export function maskAggregateVersions(row, ctx) {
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
        ? maskProfileConfig(parsed, row, ctx)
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

export function maskAggregateTvboxCache(row, ctx) {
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
