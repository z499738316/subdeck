export const SETTINGS_SECTIONS = [
  'service',
  'notify',
  'ai-billing',
  'ai-budget',
  'ai-workbench',
  'access-tokens',
  'appearance',
  'about',
] as const;

export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

export interface SettingsSectionNavItem {
  key: SettingsSection;
  label: string;
}

export const SETTINGS_SECTION_NAV: SettingsSectionNavItem[] = [
  {
    key: 'service',
    label: '服务与集成',
  },
  {
    key: 'notify',
    label: '通知',
  },
  {
    key: 'ai-billing',
    label: 'AI 计费',
  },
  {
    key: 'ai-budget',
    label: 'AI 预算',
  },
  {
    key: 'ai-workbench',
    label: 'AI 工作台',
  },
  {
    key: 'access-tokens',
    label: '访问令牌',
  },
  {
    key: 'appearance',
    label: '外观与安全',
  },
  {
    key: 'about',
    label: '关于',
  },
];

export function sectionLabel(section: SettingsSection): string {
  return SETTINGS_SECTION_NAV.find((item) => item.key === section)?.label ?? '设置';
}
