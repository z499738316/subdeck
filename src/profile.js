import { sha1 } from './infra/crypto.js';
import {
  defaultProfileGroups,
  defaultProfileSettings,
  PROFILE_DEFAULT_FINAL,
  PROFILE_DEFAULT_TEST_URL,
} from './modules/profile/constants.js';
import { normalizeProfileConfig } from './modules/profile/normalize/index.js';

/*
 * D1 整包 mihomo / Nikki 配置。
 *
 * 这里只生成受控字段：顶层白名单设置、proxy-providers、proxy-groups、
 * rule-providers、rules。配置 JSON 本身不含任何访问密钥；订阅/规则 token
 * 只在生成时从服务端读取，预览与版本快照使用 **** 掩码。
 *
 * 实现位于 src/modules/profile/：constants（上限/默认值）、normalize/（配置校验与归一化）、
 * content/（隐藏订阅链接与 YAML 生成）。本文件保留原有导出名供调用方使用。
 */

export {
  defaultProfileGroups,
  defaultProfileSettings,
  PROFILE_BUILTIN_POLICIES,
  PROFILE_DEFAULT_FINAL,
  PROFILE_DEFAULT_TEST_URL,
  PROFILE_GROUP_TYPES,
  PROFILE_LIMITS,
  PROFILE_SETTINGS,
} from './modules/profile/constants.js';
export { normalizeProfileConfig };
export { buildProfileContent } from './modules/profile/content/index.js';
export {
  ensureProfileSubscriptionLink,
  ensureProfileSubscriptionLinks,
} from './modules/profile/content/links.js';

export const PROFILE_KIND = 'profile';

export function createDefaultProfileConfig() {
  return {
    subscriptions: [],
    rules: [],
    groups: defaultProfileGroups(),
    settings: defaultProfileSettings(),
    final: PROFILE_DEFAULT_FINAL,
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
