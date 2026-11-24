/*
 * D1 整包 mihomo / Nikki 配置门面（S6-6b-3）。
 *
 * 实现位置：模块常量/归一化/内容生成见 src/modules/profile/{constants,normalize,content}；
 * 默认配置、{{BASE}} 替换与版本快照摘要迁 src/modules/profile/core/。根文件只做
 * re-export；原有导出名/typeof/arity 供调用方使用。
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
export { normalizeProfileConfig } from './modules/profile/normalize/index.js';
export { buildProfileContent } from './modules/profile/content/index.js';
export {
  ensureProfileSubscriptionLink,
  ensureProfileSubscriptionLinks,
} from './modules/profile/content/links.js';

export const PROFILE_KIND = 'profile';

export {
  createDefaultProfileConfig,
  renderProfileContent,
  profileVersionText,
  profileVersionHash,
  summarizeProfileVersion,
} from './modules/profile/core/index.js';
