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
  label: string;
  shortLabel: string;
  /** 菜单第二行（02-ui §15.4.1）：只写“里面有什么”，≤12 字。 */
  description: string;
  to: string;
  icon: LucideIcon;
  match: (pathname: string) => boolean;
}

export interface NavGroup {
  key: string;
  label: string;
  items: NavItem[];
}

const resources: NavItem = {
  key: 'resources',
  label: '资源',
  shortLabel: '资源',
  description: '规则、TVBox、书源、AI 模型',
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
    pathname.startsWith('/subscriptions/') ||
    pathname === '/generic' ||
    pathname === '/mcp' ||
    pathname.startsWith('/r/'),
};

const aggregates: NavItem = {
  key: 'aggregates',
  label: '聚合',
  shortLabel: '聚合',
  description: '公开链接与接入',
  to: '/aggregates',
  icon: Layers,
  match: (pathname) => pathname.startsWith('/aggregates') || pathname.startsWith('/profile/'),
};

const ai: NavItem = {
  key: 'ai',
  label: 'AI 助手',
  shortLabel: 'AI',
  description: '对话与工具',
  to: '/ai',
  icon: Sparkles,
  match: (pathname) => pathname === '/ai',
};

const services: NavItem = {
  key: 'services',
  label: '接入与状态',
  shortLabel: '状态',
  description: '家庭服务与客户端',
  to: '/services',
  icon: RadioTower,
  match: (pathname) => pathname.startsWith('/services'),
};

const logs: NavItem = {
  key: 'logs',
  label: '统计与日志',
  shortLabel: '日志',
  description: '流量、用量与审计',
  to: '/logs',
  icon: ScrollText,
  match: (pathname) => pathname === '/logs' || pathname === '/stats',
};

const settings: NavItem = {
  key: 'settings',
  label: '设置',
  shortLabel: '设置',
  description: '服务、通知与外观',
  to: '/settings',
  icon: Settings2,
  match: (pathname) => pathname === '/settings',
};

/** 6 个一级导航，按芋道式侧栏分为 4 组（不做可折叠组）。 */
export const NAV_GROUPS: NavGroup[] = [
  { key: 'content', label: '资源与聚合', items: [resources, aggregates] },
  { key: 'ai', label: 'AI', items: [ai] },
  { key: 'ops', label: '运行', items: [services, logs] },
  { key: 'system', label: '系统', items: [settings] },
];

/** 移动底栏保持 6 项平铺顺序。 */
export const NAV_ITEMS: NavItem[] = [resources, aggregates, ai, services, logs, settings];

const PAGE_SHORT_NAMES: { match: (pathname: string) => boolean; label: string }[] = [
  { match: (p) => p.startsWith('/r/'), label: '资源编辑器' },
  { match: (p) => p.startsWith('/profile/'), label: '整包编辑器' },
  { match: (p) => p.startsWith('/aggregates/mcp/'), label: 'MCP 聚合详情' },
  { match: (p) => p === '/rules/proxy', label: '代理规则' },
  { match: (p) => p === '/rules/replace', label: '书源净化' },
  { match: (p) => p === '/rules/toc', label: '书源目录' },
  { match: (p) => p === '/rules', label: '规则' },
  { match: (p) => p === '/tvbox', label: 'TVBox' },
  { match: (p) => p === '/booksources', label: '书源' },
  { match: (p) => p === '/opml', label: 'OPML' },
  { match: (p) => p === '/ai-models', label: 'AI 模型' },
  { match: (p) => p === '/subscriptions/new', label: '新建代理订阅' },
  { match: (p) => p.startsWith('/subscriptions/'), label: '编辑代理订阅' },
  { match: (p) => p === '/subscriptions', label: '代理订阅' },
  { match: (p) => p === '/generic', label: '通用' },
  { match: (p) => p === '/mcp', label: 'MCP 服务' },
  { match: (p) => p === '/aggregates', label: '聚合' },
  { match: (p) => p === '/ai', label: 'AI 助手' },
  { match: (p) => p === '/services/family', label: '家庭服务' },
  { match: (p) => p === '/services/clients', label: '客户端接入' },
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

export interface Crumb {
  label: string;
  to?: string;
}

const AGGREGATE_KIND_CRUMBS: Record<string, string> = {
  rules: '规则聚合',
  tvbox: 'TVBox 聚合',
  book_source: '书源聚合',
  ai: 'AI 聚合',
  profile: '整包配置',
  file: '文件聚合',
  substore: '代理订阅',
  mcp: 'MCP 聚合',
};

const RULE_TYPE_CRUMBS: Record<string, string> = {
  proxy: '代理规则',
  replace: '书源净化',
  toc: '书源目录',
};

/** 全局面包屑：祖先可点，当前页最后且不可点（02-ui §3.2）。 */
export function breadcrumbFor(pathname: string, search: string): Crumb[] {
  const home: Crumb = { label: '首页', to: '/' };
  if (pathname === '/') return [home, { label: '资源' }];
  return (
    resourceCrumbs(home, pathname) ??
    aggregateCrumbs(home, pathname, search) ??
    runtimeCrumbs(home, pathname) ?? [home, { label: currentPageLabel(pathname) }]
  );
}

function resourceCrumbs(home: Crumb, pathname: string): Crumb[] | null {
  if (pathname === '/rules' || pathname.startsWith('/rules/')) {
    const type = pathname.split('/')[2];
    return [
      home,
      { label: '资源', to: '/' },
      { label: '规则', to: '/rules' },
      ...(type ? [{ label: RULE_TYPE_CRUMBS[type] ?? '规则' }] : []),
    ];
  }
  if (pathname.startsWith('/r/')) {
    return [home, { label: '资源', to: '/' }, { label: '资源编辑器' }];
  }
  if (pathname === '/mcp') {
    return [home, { label: '资源', to: '/' }, { label: 'MCP 服务' }];
  }
  if (pathname === '/ai-models') {
    return [home, { label: '资源', to: '/' }, { label: 'AI 模型' }];
  }
  if (pathname === '/subscriptions') {
    return [home, { label: '资源', to: '/' }, { label: '代理订阅' }];
  }
  if (pathname.startsWith('/subscriptions/')) {
    return [
      home,
      { label: '资源', to: '/' },
      { label: '代理订阅', to: '/subscriptions' },
      { label: pathname === '/subscriptions/new' ? '新建' : '编辑' },
    ];
  }
  if (['/tvbox', '/booksources', '/opml', '/generic'].includes(pathname)) {
    return [home, { label: '资源', to: '/' }, { label: currentPageLabel(pathname) }];
  }
  return null;
}

function aggregateCrumbs(home: Crumb, pathname: string, search: string): Crumb[] | null {
  if (pathname.startsWith('/aggregates/mcp/')) {
    return [
      home,
      { label: '聚合', to: '/aggregates' },
      { label: 'MCP 聚合', to: '/aggregates?kind=mcp' },
      { label: '详情' },
    ];
  }
  if (pathname.startsWith('/profile/')) {
    return [home, { label: '聚合', to: '/aggregates' }, { label: '整包配置' }, { label: '详情' }];
  }
  if (pathname === '/aggregates') {
    const kind = new URLSearchParams(search).get('kind') ?? '';
    return [
      home,
      { label: '聚合', to: '/aggregates' },
      ...(kind ? [{ label: AGGREGATE_KIND_CRUMBS[kind] ?? '聚合' }] : []),
    ];
  }
  return null;
}

function runtimeCrumbs(home: Crumb, pathname: string): Crumb[] | null {
  if (pathname === '/ai') return [home, { label: 'AI 助手' }];
  if (pathname === '/services/family') {
    return [home, { label: '接入与状态', to: '/services' }, { label: '家庭服务' }];
  }
  if (pathname === '/services/clients') {
    return [home, { label: '接入与状态', to: '/services' }, { label: '客户端接入' }];
  }
  if (pathname.startsWith('/services')) return [home, { label: '接入与状态' }];
  if (pathname === '/logs' || pathname === '/stats') return [home, { label: '统计与日志' }];
  if (pathname === '/settings') return [home, { label: '设置' }];
  return null;
}
