import {
  Boxes,
  Layers,
  RadioTower,
  ScrollText,
  Settings2,
  Sparkles,
  type LucideIcon,
} from 'lucide-react';

export interface NavItem {
  key: 'resources' | 'aggregates' | 'ai' | 'services' | 'logs' | 'settings';
  index: string;
  label: string;
  shortLabel: string;
  to: string;
  icon: LucideIcon;
  match: (pathname: string) => boolean;
}

export const NAV_ITEMS: NavItem[] = [
  {
    key: 'resources',
    index: '01',
    label: '资源',
    shortLabel: '资源',
    to: '/',
    icon: Boxes,
    match: (pathname) =>
      pathname === '/' ||
      pathname === '/rules' ||
      pathname.startsWith('/rules/') ||
      pathname === '/tvbox' ||
      pathname === '/booksources' ||
      pathname === '/opml' ||
      pathname === '/ai-models' ||
      pathname === '/subscriptions' ||
      pathname === '/generic' ||
      pathname === '/mcp' ||
      pathname.startsWith('/r/'),
  },
  {
    key: 'aggregates',
    index: '02',
    label: '聚合',
    shortLabel: '聚合',
    to: '/aggregates',
    icon: Layers,
    match: (pathname) => pathname.startsWith('/aggregates') || pathname.startsWith('/profile/'),
  },
  {
    key: 'ai',
    index: '03',
    label: 'AI 助手',
    shortLabel: 'AI',
    to: '/ai',
    icon: Sparkles,
    match: (pathname) => pathname === '/ai',
  },
  {
    key: 'services',
    index: '04',
    label: '接入与状态',
    shortLabel: '状态',
    to: '/services',
    icon: RadioTower,
    match: (pathname) => pathname.startsWith('/services'),
  },
  {
    key: 'logs',
    index: '05',
    label: '统计与日志',
    shortLabel: '日志',
    to: '/logs',
    icon: ScrollText,
    match: (pathname) => pathname === '/logs' || pathname === '/stats',
  },
  {
    key: 'settings',
    index: '06',
    label: '设置',
    shortLabel: '设置',
    to: '/settings',
    icon: Settings2,
    match: (pathname) => pathname === '/settings',
  },
];

export const PAGE_SHORT_NAMES: { match: (pathname: string) => boolean; label: string }[] = [
  { match: (p) => p.startsWith('/r/'), label: '资源编辑器' },
  { match: (p) => p.startsWith('/profile/'), label: '整包编辑器' },
  { match: (p) => p === '/rules/proxy', label: '代理规则' },
  { match: (p) => p === '/rules/replace', label: '替换规则' },
  { match: (p) => p === '/rules/toc', label: 'TOC 规则' },
  { match: (p) => p === '/rules', label: '规则资源' },
  { match: (p) => p === '/tvbox', label: 'TVBox 资源' },
  { match: (p) => p === '/booksources', label: '书源' },
  { match: (p) => p === '/opml', label: 'OPML 订阅' },
  { match: (p) => p === '/ai-models', label: 'AI 模型' },
  { match: (p) => p === '/subscriptions', label: '订阅集合' },
  { match: (p) => p === '/generic', label: '其他资源' },
  { match: (p) => p === '/mcp', label: 'MCP 服务' },
  { match: (p) => p === '/aggregates/mcp', label: 'MCP 聚合' },
  { match: (p) => p.startsWith('/aggregates/mcp/'), label: 'MCP 聚合详情' },
  { match: (p) => p === '/aggregates', label: '聚合' },
  { match: (p) => p === '/ai', label: 'AI 助手' },
  { match: (p) => p === '/services/family', label: '家庭服务' },
  { match: (p) => p === '/services/clients', label: '客户端' },
  { match: (p) => p === '/services', label: '接入与状态' },
  { match: (p) => p === '/stats', label: '统计与日志' },
  { match: (p) => p === '/logs', label: '统计与日志' },
  { match: (p) => p === '/settings', label: '设置' },
  { match: (p) => p === '/', label: '资源' },
];

export function currentPageLabel(pathname: string): string {
  return PAGE_SHORT_NAMES.find((entry) => entry.match(pathname))?.label ?? '资源';
}

export function currentNavKey(pathname: string): NavItem['key'] | null {
  return NAV_ITEMS.find((item) => item.match(pathname))?.key ?? null;
}
