/*
 * 服务监控共享常量（状态页设置键与密钥错误文案）。
 * 单独成文件，避免 store 与密钥校验模块互相 import 形成环。
 */
export const MONITOR_SECRET_ERROR_MESSAGE =
  '本地密钥 secret.key 缺失或与已保存密文不匹配，无法加密新目标或状态页 Token；请恢复 secret.key 备份后重试';

export const STATUS_PAGE_KEYS = Object.freeze({
  enabled: 'monitor_status_page_enabled',
  tokenRequired: 'monitor_status_page_token_required',
  slug: 'monitor_status_page_slug',
  tokenCipher: 'monitor_status_page_token_cipher',
  tokenHint: 'monitor_status_page_token_hint',
});
