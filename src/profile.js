import { db, findResourceById, isSubscriptionEnabled } from './db.js';
import { HttpError } from './errors.js';
import { sha1 } from './crypto.js';
import { normalizeRuleType, RULE_TYPE_PROXY } from './legado-rules.js';
import { normalizeInterval } from './resources.js';
import { allocateSlugOrConflict } from './slug-input.js';
import {
  findHiddenSubscriptionLink,
  subscriptionAccessTokenForLink,
} from './substore.js';

/*
 * D1 整包 mihomo / Nikki 配置。
 *
 * 这里只生成受控字段：顶层白名单设置、proxy-providers、proxy-groups、
 * rule-providers、rules。配置 JSON 本身不含任何访问密钥；订阅/规则 token
 * 只在生成时从服务端读取，预览与版本快照使用 **** 掩码。
 */

export const PROFILE_KIND = 'profile';

export const PROFILE_LIMITS = {
  subscriptions: 20,
  rules: 50,
  groups: 20,
  membersPerGroup: 50,
};

export const PROFILE_GROUP_TYPES = ['select', 'url-test', 'fallback', 'load-balance'];
export const PROFILE_BUILTIN_POLICIES = ['DIRECT', 'REJECT'];
export const PROFILE_DEFAULT_TEST_URL = 'https://www.gstatic.com/generate_204';
export const PROFILE_DEFAULT_FINAL = 'PROXY';

export const PROFILE_SETTINGS = {
  'mixed-port': { type: 'port', default: 7890 },
  'allow-lan': { type: 'bool', default: false },
  mode: { type: 'enum', values: ['rule', 'global', 'direct'], default: 'rule' },
  'log-level': {
    type: 'enum',
    values: ['silent', 'error', 'warning', 'info', 'debug'],
    default: 'info',
  },
  ipv6: { type: 'bool', default: false },
  'unified-delay': { type: 'bool', default: true },
  'tcp-concurrent': { type: 'bool', default: true },
};

const PROFILE_SETTING_ORDER = [
  'mixed-port',
  'allow-lan',
  'mode',
  'log-level',
  'ipv6',
  'unified-delay',
  'tcp-concurrent',
];

const MAX_SUBSCRIPTION_NAME = 128;

/** 轻量读取聚合行，避免 profile.js 反向依赖 aggregates.js 造成循环导入。 */
function readAggregateRow(id) {
  const row = db
    .prepare(
      `SELECT id, slug, name, kind, config, enabled, access_token
         FROM aggregates WHERE id = ?`
    )
    .get(Number(id));
  if (!row) return null;
  let config = {};
  try {
    const parsed = JSON.parse(row.config || '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) config = parsed;
  } catch {
    /* 旧数据损坏时按空配置处理 */
  }
  return {
    id: Number(row.id),
    slug: row.slug,
    name: row.name,
    kind: row.kind || 'substore',
    config,
    enabled: Boolean(row.enabled),
    accessToken: row.access_token || '',
  };
}

export function defaultProfileSettings() {
  const settings = {};
  for (const key of PROFILE_SETTING_ORDER) settings[key] = PROFILE_SETTINGS[key].default;
  return settings;
}

function defaultGroup(name, type, members, extra = {}) {
  return {
    name,
    type,
    builtin: PROFILE_BUILTIN_POLICIES.includes(name),
    members,
    testUrl: PROFILE_DEFAULT_TEST_URL,
    interval: 300,
    ...extra,
  };
}

export function defaultProfileGroups() {
  return [
    defaultGroup('PROXY', 'select', [
      { type: 'group', name: 'AUTO' },
      { type: 'builtin', name: 'DIRECT' },
    ]),
    defaultGroup('AUTO', 'url-test', []),
    defaultGroup('DIRECT', 'select', [], { builtin: true }),
    defaultGroup('REJECT', 'select', [], { builtin: true }),
  ];
}

export function createDefaultProfileConfig() {
  return {
    subscriptions: [],
    rules: [],
    groups: defaultProfileGroups(),
    settings: defaultProfileSettings(),
    final: PROFILE_DEFAULT_FINAL,
  };
}

/* ------------------------------------------------------------------ */
/* 基础解析                                                            */
/* ------------------------------------------------------------------ */

function textLength(value) {
  return Array.from(String(value ?? '')).length;
}

function hasForbiddenNameChar(value) {
  return /[\u0000-\u001f\u007f,]/.test(String(value ?? '')); // eslint-disable-line no-control-regex -- 有意拒绝名称中的 C0 控制字符、DEL 和逗号
}

function normalizeBoolean(value, fallback) {
  if (typeof value === 'boolean') return value;
  if (value === 1 || value === 0) return Boolean(value);
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase();
    if (text === 'true' || text === '1') return true;
    if (text === 'false' || text === '0') return false;
  }
  return fallback;
}

function normalizePort(value) {
  if (typeof value === 'string' && !/^\d+$/.test(value.trim())) return null;
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1 || number > 65535) return null;
  return number;
}

function normalizeTestUrl(value) {
  const text = String(value ?? '').trim();
  if (!text) return { value: PROFILE_DEFAULT_TEST_URL, valid: true };
  if (text.length > 500) return { value: text, valid: false };
  try {
    const url = new URL(text);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return { value: text, valid: false };
    }
    if (url.username || url.password) return { value: text, valid: false };
    return { value: text, valid: true };
  } catch {
    return { value: text, valid: false };
  }
}

function parseSubscriptionEntry(raw) {
  if (typeof raw === 'string') return { name: raw.trim(), interval: 3600 };
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return {
      name: String(raw.name ?? '').trim(),
      interval: normalizeInterval(raw.interval, 3600),
    };
  }
  return { name: '', interval: 3600 };
}

function parseRuleEntry(raw) {
  if (typeof raw === 'number' || (typeof raw === 'string' && /^\d+$/.test(raw.trim()))) {
    return { type: 'resource', id: Number(raw), interval: 86400, name: '' };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { type: 'resource', id: 0, interval: 86400, name: '' };
  }
  const type = raw.type === 'aggregate' ? 'aggregate' : 'resource';
  return {
    type,
    id: Number(raw.id),
    interval: normalizeInterval(raw.interval, 86400),
    name: String(raw.name ?? '').trim(),
  };
}

function parseMemberEntry(raw) {
  if (typeof raw === 'string') {
    const name = raw.trim();
    if (PROFILE_BUILTIN_POLICIES.includes(name)) return { type: 'builtin', name };
    return { type: '', name };
  }
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const type = ['subscription', 'group', 'builtin'].includes(raw.type) ? raw.type : '';
    return { type, name: String(raw.name ?? '').trim() };
  }
  return { type: '', name: '' };
}

/* ------------------------------------------------------------------ */
/* 校验                                                                */
/* ------------------------------------------------------------------ */

/**
 * 归一化整包配置。所有错误通过 options.errors / options.fieldErrors 返回，
 * 调用方决定是否 400；读取旧数据时使用 strict=false 静默降级。
 */
export function normalizeProfileConfig(rawConfig = {}, {
  previous = null,
  strict = true,
  warnings = [],
  errors = [],
  fieldErrors = [],
} = {}) {
  const raw =
    rawConfig && typeof rawConfig === 'object' && !Array.isArray(rawConfig) ? rawConfig : {};
  const before =
    previous && typeof previous === 'object' && !Array.isArray(previous) ? previous : {};

  const addError = (field, message) => {
    if (strict) {
      errors.push(message);
      fieldErrors.push({ field, message });
    }
  };
  const addWarning = (message) => {
    if (strict) warnings.push(message);
  };

  /* 订阅 */
  const rawSubscriptions =
    raw.subscriptions !== undefined ? raw.subscriptions : before.subscriptions;
  const subscriptions = [];
  const subscriptionNames = new Set();
  if (rawSubscriptions !== undefined && rawSubscriptions !== null) {
    if (!Array.isArray(rawSubscriptions)) {
      addError('subscriptions', '代理订阅列表格式不正确');
    } else {
      if (rawSubscriptions.length > PROFILE_LIMITS.subscriptions) {
        addError(
          'subscriptions',
          `代理订阅最多 ${PROFILE_LIMITS.subscriptions} 个`
        );
      }
      rawSubscriptions
        .slice(0, PROFILE_LIMITS.subscriptions)
        .forEach((item, index) => {
          const entry = parseSubscriptionEntry(item);
          if (!entry.name) {
            addError(`subscriptions.${index}.name`, '代理订阅名称不能为空');
            return;
          }
          if (textLength(entry.name) > MAX_SUBSCRIPTION_NAME) {
            addError(
              `subscriptions.${index}.name`,
              `代理订阅名称不能超过 ${MAX_SUBSCRIPTION_NAME} 个字符`
            );
            return;
          }
          if (hasForbiddenNameChar(entry.name)) {
            addError(
              `subscriptions.${index}.name`,
              '代理订阅名称不能包含逗号、换行或控制字符'
            );
            return;
          }
          if (subscriptionNames.has(entry.name)) {
            addWarning(`代理订阅「${entry.name}」重复，已忽略`);
            return;
          }
          subscriptionNames.add(entry.name);
          if (!isSubscriptionEnabled(entry.name)) {
            addWarning(`代理订阅「${entry.name}」已停用，生成时会跳过`);
          }
          subscriptions.push({ name: entry.name, interval: entry.interval });
        });
    }
  }

  /* 规则集 */
  const rawRules = raw.rules !== undefined ? raw.rules : before.rules;
  const rules = [];
  const ruleKeys = new Set();
  if (rawRules !== undefined && rawRules !== null) {
    if (!Array.isArray(rawRules)) {
      addError('rules', '规则集列表格式不正确');
    } else {
      if (rawRules.length > PROFILE_LIMITS.rules) {
        addError('rules', `规则集最多 ${PROFILE_LIMITS.rules} 个`);
      }
      rawRules.slice(0, PROFILE_LIMITS.rules).forEach((item, index) => {
        const entry = parseRuleEntry(item);
        if (!Number.isInteger(entry.id) || entry.id <= 0) {
          addError(`rules.${index}.id`, '规则集引用无效');
          return;
        }
        const key = `${entry.type}:${entry.id}`;
        if (ruleKeys.has(key)) {
          addWarning(`规则集 #${entry.id} 重复，已忽略`);
          return;
        }
        ruleKeys.add(key);

        let name = entry.name;
        let enabled = true;
        let valid = true;
        if (entry.type === 'aggregate') {
          const aggregate = readAggregateRow(entry.id);
          if (!aggregate) {
            addError(`rules.${index}.id`, `规则聚合 #${entry.id} 不存在`);
            valid = false;
          } else if (
            aggregate.kind !== 'rules' ||
            normalizeRuleType(aggregate.config?.ruleType) !== RULE_TYPE_PROXY
          ) {
            addError(
              `rules.${index}.id`,
              `「${aggregate.name}」不是代理规则聚合`
            );
            valid = false;
          } else {
            name = aggregate.name;
            enabled = Boolean(aggregate.enabled);
          }
        } else {
          const resource = findResourceById(entry.id);
          if (!resource) {
            addError(`rules.${index}.id`, `规则资源 #${entry.id} 不存在`);
            valid = false;
          } else if (
            resource.kind !== 'rules' ||
            normalizeRuleType(resource.ruleType) !== RULE_TYPE_PROXY
          ) {
            addError(`rules.${index}.id`, `「${resource.name}」不是代理规则资源`);
            valid = false;
          } else {
            name = resource.name;
            enabled = Boolean(resource.enabled);
          }
        }
        if (!valid) return;
        if (!enabled) {
          addWarning(`规则集「${name}」已停用，生成时会跳过`);
        }
        rules.push({
          type: entry.type,
          id: entry.id,
          name,
          interval: entry.interval,
        });
      });
    }
  }

  /* 策略组：先建立名称表，再解析成员引用与环。 */
  const rawGroups = raw.groups !== undefined ? raw.groups : before.groups;
  const groupShells = [];
  const groupIndexByName = new Map();
  if (rawGroups === undefined || rawGroups === null) {
    const template = defaultProfileGroups();
    template.forEach((group, index) => {
      groupShells.push({
        ...group,
        members: [],
        rawMembers: [...group.members],
        rawMembersValid: true,
        rawIndex: index,
      });
      groupIndexByName.set(group.name, index);
    });
  } else if (!Array.isArray(rawGroups)) {
    addError('groups', '策略组列表格式不正确');
  } else {
    if (rawGroups.length > PROFILE_LIMITS.groups) {
      addError('groups', `策略组最多 ${PROFILE_LIMITS.groups} 个`);
    }
    rawGroups.slice(0, PROFILE_LIMITS.groups).forEach((rawGroup, index) => {
      if (!rawGroup || typeof rawGroup !== 'object' || Array.isArray(rawGroup)) {
        addError(`groups.${index}.name`, '策略组配置格式不正确');
        return;
      }
      const name = String(rawGroup.name ?? '').trim();
      if (!name) {
        addError(`groups.${index}.name`, '策略组名称不能为空');
        return;
      }
      if (textLength(name) > 40) {
        addError(`groups.${index}.name`, '策略组名称不能超过 40 个字符');
        return;
      }
      if (hasForbiddenNameChar(name)) {
        addError(
          `groups.${index}.name`,
          '策略组名称不能包含逗号、换行或控制字符'
        );
        return;
      }
      if (groupIndexByName.has(name)) {
        addError(`groups.${index}.name`, `策略组名称「${name}」重复`);
        return;
      }
      const builtin = PROFILE_BUILTIN_POLICIES.includes(name);
      if (builtin) {
        groupShells.push({
          name,
          type: 'select',
          builtin: true,
          members: [],
          testUrl: PROFILE_DEFAULT_TEST_URL,
          interval: 300,
          rawMembers: [],
        });
        groupIndexByName.set(name, groupShells.length - 1);
        return;
      }
      const type = PROFILE_GROUP_TYPES.includes(rawGroup.type)
        ? rawGroup.type
        : 'select';
      if (rawGroup.type !== undefined && rawGroup.type !== null && !PROFILE_GROUP_TYPES.includes(rawGroup.type)) {
        addError(
          `groups.${index}.type`,
          `策略组类型必须是 ${PROFILE_GROUP_TYPES.join(' / ')}`
        );
      }
      const testUrl = normalizeTestUrl(rawGroup.testUrl);
      if (!testUrl.valid) {
        addError(`groups.${index}.testUrl`, '测试地址必须是合法的 http/https 地址');
      }
      groupShells.push({
        name,
        type,
        builtin: false,
        members: [],
        testUrl: testUrl.value,
        interval: normalizeInterval(rawGroup.interval, 300),
        rawMembers: Array.isArray(rawGroup.members) ? rawGroup.members : [],
        rawMembersValid: rawGroup.members === undefined || Array.isArray(rawGroup.members),
        rawIndex: index,
      });
      groupIndexByName.set(name, groupShells.length - 1);
    });
  }

  const groupNames = new Set(groupShells.map((group) => group.name));
  const subscriptionNameSet = new Set(subscriptions.map((item) => item.name));

  for (let index = 0; index < groupShells.length; index += 1) {
    const group = groupShells[index];
    if (group.builtin) continue;
    const rawMembers = group.rawMembers || [];
    if (!group.rawMembersValid) {
      addError(`groups.${group.rawIndex}.members`, '策略组成员列表格式不正确');
      continue;
    }
    if (rawMembers.length > PROFILE_LIMITS.membersPerGroup) {
      addError(
        `groups.${group.rawIndex}.members`,
        `每个策略组最多 ${PROFILE_LIMITS.membersPerGroup} 个成员`
      );
    }
    const seen = new Set();
    for (let memberIndex = 0; memberIndex < rawMembers.length; memberIndex += 1) {
      if (group.members.length >= PROFILE_LIMITS.membersPerGroup) break;
      const member = parseMemberEntry(rawMembers[memberIndex]);
      if (!member.name) {
        addError(
          `groups.${group.rawIndex}.members.${memberIndex}`,
          '策略组成员名称不能为空'
        );
        continue;
      }
      let type = member.type;
      if (PROFILE_BUILTIN_POLICIES.includes(member.name)) type = 'builtin';
      else if (!type) {
        if (groupNames.has(member.name)) type = 'group';
        else if (subscriptionNameSet.has(member.name)) type = 'subscription';
      }
      if (type === 'builtin') {
        if (!PROFILE_BUILTIN_POLICIES.includes(member.name)) {
          addError(
            `groups.${group.rawIndex}.members.${memberIndex}`,
            `内置策略只能是 DIRECT 或 REJECT`
          );
          continue;
        }
      } else if (type === 'group') {
        if (!groupNames.has(member.name)) {
          addError(
            `groups.${group.rawIndex}.members.${memberIndex}`,
            `引用的策略组「${member.name}」不存在`
          );
          continue;
        }
      } else if (type === 'subscription') {
        if (!subscriptionNameSet.has(member.name)) {
          addError(
            `groups.${group.rawIndex}.members.${memberIndex}`,
            `引用的代理订阅「${member.name}」不存在`
          );
          continue;
        }
      } else {
        addError(
          `groups.${group.rawIndex}.members.${memberIndex}`,
          `引用的成员「${member.name}」不存在`
        );
        continue;
      }
      const key = `${type}:${member.name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      group.members.push({ type, name: member.name });
    }
  }

  /* 环检测：只跟踪自定义策略组之间的引用。 */
  const cycleGroups = new Map(
    groupShells
      .filter((group) => !group.builtin)
      .map((group) => [
        group.name,
        group.members
          .filter((member) => member.type === 'group')
          .map((member) => member.name),
      ])
  );
  const color = new Map();
  const stack = [];
  let reportedCycle = null;
  const visit = (name) => {
    if (reportedCycle) return;
    const state = color.get(name) || 0;
    if (state === 1) {
      const start = stack.indexOf(name);
      const path = [...stack.slice(start), name];
      reportedCycle = path;
      return;
    }
    if (state === 2) return;
    color.set(name, 1);
    stack.push(name);
    for (const next of cycleGroups.get(name) || []) {
      if (cycleGroups.has(next)) visit(next);
      if (reportedCycle) return;
    }
    stack.pop();
    color.set(name, 2);
  };
  for (const name of cycleGroups.keys()) {
    visit(name);
    if (reportedCycle) break;
  }
  if (reportedCycle) {
    const message = `策略组存在循环引用：${reportedCycle.join(' → ')}`;
    errors.push(message);
    const first = reportedCycle[0];
    const index = groupIndexByName.get(first);
    fieldErrors.push({
      field: index === undefined ? 'groups' : `groups.${index}.members`,
      message,
    });
  }

  /* 设置：只接受白名单字段，非法值直接报字段错误。 */
  const rawSettings =
    raw.settings && typeof raw.settings === 'object' && !Array.isArray(raw.settings)
      ? raw.settings
      : {};
  const previousSettings =
    before.settings && typeof before.settings === 'object' && !Array.isArray(before.settings)
      ? before.settings
      : {};
  const settings = { ...defaultProfileSettings() };
  for (const key of PROFILE_SETTING_ORDER) {
    if (previousSettings[key] !== undefined) settings[key] = previousSettings[key];
  }
  for (const key of PROFILE_SETTING_ORDER) {
    if (rawSettings[key] === undefined) continue;
    const spec = PROFILE_SETTINGS[key];
    if (spec.type === 'port') {
      const port = normalizePort(rawSettings[key]);
      if (port === null) {
        addError(`settings.${key}`, `${key} 必须是 1–65535 的整数`);
      } else {
        settings[key] = port;
      }
    } else if (spec.type === 'bool') {
      const value = normalizeBoolean(rawSettings[key], null);
      if (value === null) {
        addError(`settings.${key}`, `${key} 必须是布尔值`);
      } else {
        settings[key] = value;
      }
    } else if (spec.type === 'enum') {
      const value = String(rawSettings[key] ?? '').trim();
      if (!spec.values.includes(value)) {
        addError(`settings.${key}`, `${key} 必须是 ${spec.values.join(' / ')}`);
      } else {
        settings[key] = value;
      }
    }
  }
  const normalizedSettings = {};
  for (const key of PROFILE_SETTING_ORDER) normalizedSettings[key] = settings[key];

  /* 最终规则 */
  const rawFinal = raw.final !== undefined ? raw.final : before.final;
  let final;
  if (rawFinal === undefined || rawFinal === null || String(rawFinal).trim() === '') {
    final = groupNames.has(PROFILE_DEFAULT_FINAL) ? PROFILE_DEFAULT_FINAL : 'DIRECT';
    if (!groupNames.has(PROFILE_DEFAULT_FINAL)) {
      addWarning('未找到 PROXY 策略组，最终规则已回退 DIRECT');
    }
  } else {
    final = String(rawFinal).trim();
    if (
      !PROFILE_BUILTIN_POLICIES.includes(final) &&
      !groupNames.has(final)
    ) {
      addError('final', '最终规则必须选择 DIRECT、REJECT 或已存在的策略组');
      final = 'DIRECT';
    }
  }

  return {
    config: {
      subscriptions,
      rules,
      groups: groupShells.map((group) => ({
        name: group.name,
        type: group.type,
        builtin: Boolean(group.builtin),
        members: group.members.map((member) => ({ type: member.type, name: member.name })),
        testUrl: group.testUrl,
        interval: group.interval,
      })),
      settings: normalizedSettings,
      final,
    },
  };
}

/* ------------------------------------------------------------------ */
/* 生成                                                                */
/* ------------------------------------------------------------------ */

function quote(value) {
  return JSON.stringify(String(value ?? ''));
}

function commentText(value) {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' '); // eslint-disable-line no-control-regex -- 有意把连续 C0 控制字符和 DEL 合并成一个空格
}

function sanitizeFilePart(value, fallback) {
  const text = String(value || '')
    .replace(/[^A-Za-z0-9_-]/g, '_')
    .replace(/^_+/, '')
    .slice(0, 60);
  return text || fallback;
}

/*
 * 隐藏订阅链接使用统一 slug 内核：前缀 sub、随机 8 位小写 base36，
 * 在资源/聚合共享命名空间内查重；耗尽转 409 SLUG_COLLISION_EXHAUSTED。
 */
function hiddenLinkSlugTaken(slug) {
  if (db.prepare('SELECT 1 AS found FROM aggregates WHERE slug = ?').get(slug)) return true;
  return Boolean(db.prepare('SELECT 1 AS found FROM resources WHERE slug = ?').get(slug));
}

function allocateSubscriptionLinkSlug() {
  return allocateSlugOrConflict({ prefix: 'sub', exists: hiddenLinkSlugTaken });
}

/**
 * 保证订阅有一个可公开访问的隐藏单订阅链接。只做数据库操作，不触发
 * Sub-Store 网络请求；第一次访问该 /sub 链接时才由原流程解析订阅。
 */
export function ensureProfileSubscriptionLink(name) {
  const subscriptionName = String(name || '').trim();
  const existing = findHiddenSubscriptionLink(subscriptionName);
  const accessToken = subscriptionAccessTokenForLink(subscriptionName);
  if (existing) {
    return {
      slug: existing.slug,
      publicPath: existing.publicPath,
      accessToken,
      created: false,
    };
  }
  const slug = allocateSubscriptionLinkSlug();
  const now = new Date().toISOString();
  const displayName = `${subscriptionName.slice(0, 70)} · 订阅链接`;
  db.prepare(
    `INSERT INTO aggregates
      (slug, name, kind, collection, rule_ids, rule_policies, options, config,
       access_token, enabled, hidden, revision, created_at, updated_at)
     VALUES (?, ?, 'substore', '', '[]', '{}', '{}', ?, ?, 1, 1, 1, ?, ?)`
  ).run(
    slug,
    displayName,
    JSON.stringify({ subscriptions: [subscriptionName] }),
    accessToken || null,
    now,
    now
  );
  return {
    slug,
    publicPath: `/sub/${slug}.yaml`,
    accessToken,
    created: true,
  };
}

/** 保存时预创建隐藏链接；停用订阅不创建，避免无意义记录。 */
export function ensureProfileSubscriptionLinks(config) {
  const list = Array.isArray(config?.subscriptions) ? config.subscriptions : [];
  for (const item of list) {
    const name = String(item?.name || '').trim();
    if (!name || !isSubscriptionEnabled(name)) continue;
    ensureProfileSubscriptionLink(name);
  }
}

function subscriptionLinkInfo(name, { create = true } = {}) {
  if (create) return ensureProfileSubscriptionLink(name);
  const existing = findHiddenSubscriptionLink(name);
  if (existing) {
    return {
      slug: existing.slug,
      publicPath: existing.publicPath,
      accessToken: subscriptionAccessTokenForLink(name),
      created: false,
    };
  }
  const slug = allocateSubscriptionLinkSlug();
  return {
    slug,
    publicPath: `/sub/${slug}.yaml`,
    accessToken: subscriptionAccessTokenForLink(name),
    created: false,
  };
}

function renderToken(token, maskTokens) {
  return maskTokens ? '****' : encodeURIComponent(token);
}

function publicUrl(baseUrl, publicPath, token, maskTokens) {
  const configured = String(baseUrl || '').trim().replace(/\/+$/, '');
  const base = configured || '{{BASE}}';
  const query = token ? `?token=${renderToken(token, maskTokens)}` : '';
  return `${base}${publicPath}${query}`;
}

function yamlScalar(value) {
  if (typeof value === 'boolean' || typeof value === 'number') return String(value);
  const text = String(value ?? '');
  // 白名单枚举只有安全字符，保持 mihomo 常见写法（mode: rule）。
  if (/^[A-Za-z0-9._-]+$/.test(text)) return text;
  return quote(text);
}

function resolveRuleSource(entry) {
  if (entry.type === 'aggregate') {
    const aggregate = readAggregateRow(entry.id);
    if (
      !aggregate ||
      aggregate.kind !== 'rules' ||
      normalizeRuleType(aggregate.config?.ruleType) !== RULE_TYPE_PROXY
    ) {
      return null;
    }
    return {
      enabled: Boolean(aggregate.enabled),
      name: aggregate.name,
      slug: aggregate.slug,
      behavior: aggregate.config?.behavior || 'classical',
      format: aggregate.config?.format || 'text',
      accessToken: aggregate.accessToken || '',
      interval: entry.interval,
    };
  }
  const resource = findResourceById(entry.id);
  if (
    !resource ||
    resource.kind !== 'rules' ||
    normalizeRuleType(resource.ruleType) !== RULE_TYPE_PROXY
  ) {
    return null;
  }
  return {
    enabled: Boolean(resource.enabled),
    name: resource.name,
    slug: resource.slug,
    behavior: resource.behavior || 'classical',
    format: resource.format || 'text',
    accessToken: resource.accessToken || '',
    interval: entry.interval,
  };
}

/**
 * 生成整包 YAML。返回内容始终是确定性字节串（不含时间戳/随机值）。
 * baseUrl 为空时保留 {{BASE}} 占位符；调用方按请求替换。
 */
export function buildProfileContent(aggregate, {
  baseUrl = '',
  maskTokens = false,
  createLinks = true,
  normalize = true,
} = {}) {
  const { config } = normalize
    ? normalizeProfileConfig(aggregate?.config || {}, { strict: false })
    : { config: aggregate?.config || {} };
  const warnings = [];
  const skipped = [];
  const configuredMembers =
    (config.subscriptions?.length || 0) + (config.rules?.length || 0);

  const providers = [];
  const usedProviderPaths = new Set();
  for (const subscription of config.subscriptions || []) {
    if (!isSubscriptionEnabled(subscription.name)) {
      skipped.push({ type: 'subscription', name: subscription.name, reason: '已停用' });
      warnings.push(`代理订阅「${subscription.name}」已停用，已跳过`);
      continue;
    }
    const link = subscriptionLinkInfo(subscription.name, { create: createLinks });
    let providerPath = `./proxy-providers/${sanitizeFilePart(subscription.name, 'subscription')}.yaml`;
    let pathSuffix = 2;
    while (usedProviderPaths.has(providerPath)) {
      providerPath = `./proxy-providers/${sanitizeFilePart(subscription.name, 'subscription')}_${pathSuffix}.yaml`;
      pathSuffix += 1;
    }
    usedProviderPaths.add(providerPath);
    providers.push({
      name: subscription.name,
      interval: normalizeInterval(subscription.interval, 3600),
      path: providerPath,
      url: publicUrl(baseUrl, link.publicPath, link.accessToken, maskTokens),
    });
  }

  const ruleProviders = [];
  const usedProviderNames = new Set();
  const usedPaths = new Set(usedProviderPaths);
  for (const entry of config.rules || []) {
    const source = resolveRuleSource(entry);
    if (!source) {
      skipped.push({
        type: 'rule',
        name: entry.name || `#${entry.id}`,
        reason: '已删除或不可用',
      });
      warnings.push(`规则集「${entry.name || `#${entry.id}`}」不存在或不可用，已跳过`);
      continue;
    }
    if (!source.enabled) {
      skipped.push({ type: 'rule', name: source.name, reason: '已停用' });
      warnings.push(`规则集「${source.name}」已停用，已跳过`);
      continue;
    }
    let providerName = sanitizeFilePart(`rules_${source.slug}`, `rules_${entry.id}`);
    let suffix = 2;
    while (usedProviderNames.has(providerName)) {
      providerName = sanitizeFilePart(`rules_${source.slug}_${suffix}`, `rules_${entry.id}`);
      suffix += 1;
    }
    usedProviderNames.add(providerName);
    let path = `./rules/${providerName}.yaml`;
    let pathSuffix = 2;
    while (usedPaths.has(path)) {
      path = `./rules/${providerName}_${pathSuffix}.yaml`;
      pathSuffix += 1;
    }
    usedPaths.add(path);
    const behavior = ['classical', 'domain', 'ipcidr'].includes(source.behavior)
      ? source.behavior
      : 'classical';
    const format = source.format === 'yaml' ? 'yaml' : 'text';
    ruleProviders.push({
      name: providerName,
      behavior,
      format,
      interval: normalizeInterval(source.interval, 86400),
      path,
      url: publicUrl(
        baseUrl,
        `/rules/proxy/${source.slug}.list`,
        source.accessToken,
        maskTokens
      ),
    });
  }

  if (configuredMembers > 0 && skipped.length >= configuredMembers) {
    throw new HttpError(409, '没有可用成员，无法生成整包配置', {
      code: 'profile_no_members',
      warnings,
      skipped,
    });
  }
  if (configuredMembers === 0) {
    throw new HttpError(409, '还没有配置订阅或规则集，无法生成整包配置', {
      code: 'profile_no_members',
      warnings: ['还没有配置订阅或规则集'],
      skipped,
    });
  }

  const providerByName = new Map(providers.map((provider) => [provider.name, provider]));
  const groupByName = new Map((config.groups || []).map((group) => [group.name, group]));
  const emitted = new Set(
    (config.groups || []).filter((group) => !group.builtin).map((group) => group.name)
  );

  const resolvedMembers = (group) => {
    const proxies = [];
    const use = [];
    for (const member of group.members || []) {
      if (member.type === 'builtin') {
        proxies.push(member.name);
      } else if (member.type === 'group') {
        const target = groupByName.get(member.name);
        if (!target) continue;
        if (target.builtin) {
          proxies.push(target.name);
        } else if (emitted.has(target.name)) {
          proxies.push(target.name);
        }
      } else if (member.type === 'subscription') {
        const provider = providerByName.get(member.name);
        if (provider) use.push(provider.name);
      }
    }
    return { proxies, use };
  };

  let changed = true;
  while (changed) {
    changed = false;
    for (const group of config.groups || []) {
      if (group.builtin || !emitted.has(group.name)) continue;
      const members = resolvedMembers(group);
      if (!members.proxies.length && !members.use.length) {
        emitted.delete(group.name);
        changed = true;
      }
    }
  }

  const emittedGroups = [];
  for (const group of config.groups || []) {
    if (group.builtin || !emitted.has(group.name)) continue;
    const members = resolvedMembers(group);
    if (!members.proxies.length && !members.use.length) continue;
    emittedGroups.push({ group, ...members });
  }
  for (const group of config.groups || []) {
    if (!group.builtin && !emitted.has(group.name)) {
      warnings.push(`策略组「${group.name}」没有可用成员，已跳过`);
    }
  }

  let finalPolicy = config.final;
  if (
    !PROFILE_BUILTIN_POLICIES.includes(finalPolicy) &&
    !emitted.has(finalPolicy)
  ) {
    warnings.push(`最终规则引用的策略组「${finalPolicy}」不可用，已回退 DIRECT`);
    finalPolicy = 'DIRECT';
  }
  const rulePolicy = emitted.has('PROXY')
    ? 'PROXY'
    : emitted.has(finalPolicy)
      ? finalPolicy
      : 'DIRECT';

  const lines = [];
  lines.push('# Sub-Deck 整包配置');
  lines.push(`# 名称：${commentText(aggregate?.name || '')}`);
  lines.push('# 由 Sub-Deck 自动生成，请勿手动修改');
  for (const item of skipped) {
    lines.push(`# 已跳过${item.type === 'subscription' ? '代理订阅' : '规则集'}「${commentText(item.name)}」：${commentText(item.reason)}`);
  }
  lines.push('');
  for (const key of PROFILE_SETTING_ORDER) {
    lines.push(`${key}: ${yamlScalar(config.settings?.[key])}`);
  }

  if (providers.length) {
    lines.push('');
    lines.push('proxy-providers:');
    for (const provider of providers) {
      lines.push(`  ${quote(provider.name)}:`);
      lines.push('    type: http');
      lines.push(`    url: ${quote(provider.url)}`);
      lines.push(`    interval: ${provider.interval}`);
      lines.push(`    path: ${quote(provider.path)}`);
      lines.push('    health-check:');
      lines.push('      enable: true');
      lines.push(`      url: ${quote(PROFILE_DEFAULT_TEST_URL)}`);
      lines.push('      interval: 300');
    }
  }

  if (emittedGroups.length) {
    lines.push('');
    lines.push('proxy-groups:');
    for (const item of emittedGroups) {
      const { group, proxies, use } = item;
      lines.push(`  - name: ${quote(group.name)}`);
      lines.push(`    type: ${group.type}`);
      if (group.type === 'url-test' || group.type === 'fallback' || group.type === 'load-balance') {
        lines.push(`    url: ${quote(group.testUrl || PROFILE_DEFAULT_TEST_URL)}`);
        lines.push(`    interval: ${normalizeInterval(group.interval, 300)}`);
      }
      if (group.type === 'url-test') lines.push('    tolerance: 50');
      if (group.type === 'load-balance') lines.push('    strategy: round-robin');
      if (group.type === 'url-test' || group.type === 'fallback' || group.type === 'load-balance') {
        lines.push('    lazy: true');
      }
      if (proxies.length) {
        lines.push('    proxies:');
        for (const name of proxies) lines.push(`      - ${quote(name)}`);
      }
      if (use.length) {
        lines.push('    use:');
        for (const name of use) lines.push(`      - ${quote(name)}`);
      }
    }
  }

  if (ruleProviders.length) {
    lines.push('');
    lines.push('rule-providers:');
    for (const provider of ruleProviders) {
      lines.push(`  ${quote(provider.name)}:`);
      lines.push('    type: http');
      lines.push(`    behavior: ${provider.behavior}`);
      lines.push(`    format: ${provider.format}`);
      lines.push(`    url: ${quote(provider.url)}`);
      lines.push(`    interval: ${provider.interval}`);
      lines.push(`    path: ${quote(provider.path)}`);
    }
  }

  lines.push('');
  lines.push('rules:');
  for (const provider of ruleProviders) {
    lines.push(`  - ${quote(`RULE-SET,${provider.name},${rulePolicy}`)}`);
  }
  lines.push(`  - ${quote(`MATCH,${finalPolicy}`)}`);
  lines.push('');

  const content = lines.join('\n');
  return {
    content,
    stats: {
      subscriptions: config.subscriptions?.length || 0,
      enabledSubscriptions: providers.length,
      rules: config.rules?.length || 0,
      enabledRules: ruleProviders.length,
      groups: config.groups?.length || 0,
      emittedGroups: emittedGroups.length,
      providers: providers.length,
      ruleProviders: ruleProviders.length,
      skipped: skipped.length,
      bytes: Buffer.byteLength(content, 'utf8'),
    },
    warnings,
    skipped,
  };
}

/** 用 {{BASE}} 占位符替换为实际公开地址；占位符来自受控生成器。 */
export function renderProfileContent(content, baseUrl) {
  const base = String(baseUrl || '').trim().replace(/\/+$/, '');
  return String(content || '').replaceAll('{{BASE}}', () => base);
}

/* ------------------------------------------------------------------ */
/* 版本快照                                                            */
/* ------------------------------------------------------------------ */

/**
 * 版本只保存配置摘要（不含 token、URL 或订阅地址），用于 diff 与恢复。
 * 内容确定性：同一配置永远产生相同字节，便于哈希比较。
 */
export function profileVersionText(config) {
  const normalized =
    config && typeof config === 'object' && !Array.isArray(config)
      ? config
      : normalizeProfileConfig({}, { strict: false }).config;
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
    settings: { ...defaultProfileSettings(), ...(normalized.settings || {}) },
    final: String(normalized.final || 'DIRECT'),
  };
  return `${JSON.stringify(safe, null, 2)}\n`;
}

export function profileVersionHash(config) {
  return sha1(profileVersionText(config));
}

function configFieldSummary(previous, next) {
  const changed = [];
  for (const key of ['subscriptions', 'rules', 'groups', 'settings', 'final']) {
    if (JSON.stringify(previous?.[key]) !== JSON.stringify(next?.[key])) changed.push(key);
  }
  return {
    subscriptions: next?.subscriptions?.length || 0,
    rules: next?.rules?.length || 0,
    groups: next?.groups?.length || 0,
    changed,
  };
}

export function summarizeProfileVersion(previousConfig, nextConfig) {
  return configFieldSummary(previousConfig, nextConfig);
}
