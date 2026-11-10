export const SETTINGS_SECTIONS = [
  'service',
  'notify',
  'ai-billing',
  'ai-budget',
  'appearance',
  'about',
] as const;

export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

export interface SettingsSectionNavItem {
  key: SettingsSection;
  index: string;
  label: string;
  description: string;
}

export const SETTINGS_SECTION_NAV: SettingsSectionNavItem[] = [
  {
    key: 'service',
    index: '01',
    label: '服务与集成',
    description: '公开地址、订阅引擎、版本、备案与校验',
  },
  {
    key: 'notify',
    index: '02',
    label: '通知',
    description: '去重策略、渠道与发送记录',
  },
  {
    key: 'ai-billing',
    index: '03',
    label: 'AI 计费',
    description: '节假日数据与远程刷新',
  },
  {
    key: 'ai-budget',
    index: '04',
    label: 'AI 预算',
    description: '全局预算执行开关',
  },
  {
    key: 'appearance',
    index: '05',
    label: '外观与安全',
    description: '主题、账号与密码',
  },
  {
    key: 'about',
    index: '06',
    label: '关于',
    description: '版本与项目简介',
  },
];

export function sectionLabel(section: SettingsSection): string {
  return SETTINGS_SECTION_NAV.find((item) => item.key === section)?.label ?? '设置';
}
