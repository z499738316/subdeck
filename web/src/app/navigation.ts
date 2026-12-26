import {
  Boxes,
  Layers,
  Puzzle,
  RadioTower,
  ScrollText,
  Settings2,
  Sparkles,
  type LucideIcon,
} from 'lucide-react';

export interface NavItem {
  key: string;
  label: string;
  shortLabel: string;
  to: string;
  icon: LucideIcon;
  match: (pathname: string) => boolean;
  testId?: string;
  /** 悬停全名（02-ui §2.6）；仅插件项设置，纯展示，不参与路由匹配。 */
  title?: string;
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
  to: '/aggregates',
  icon: Layers,
  match: (pathname) => pathname.startsWith('/aggregates') || pathname.startsWith('/profile/'),
};

const ai: NavItem = {
  key: 'ai',
  label: 'AI 工作台',
  shortLabel: 'AI',
  to: '/ai',
  icon: Sparkles,
  match: (pathname) => pathname === '/ai',
};

const monitor: NavItem = {
  key: 'monitor',
  label: '监控',
  shortLabel: '监控',
  to: '/monitor',
  icon: RadioTower,
  match: (pathname) => pathname === '/monitor' || pathname.startsWith('/monitor/'),
};

const logs: NavItem = {
  key: 'logs',
  label: '统计与日志',
  shortLabel: '日志',
  to: '/logs',
  icon: ScrollText,
  match: (pathname) => pathname === '/logs' || pathname === '/stats',
};

const plugins: NavItem = {
  key: 'plugins',
  label: '插件管理',
  shortLabel: '插件',
  to: '/plugins',
  icon: Puzzle,
  match: (pathname) => pathname === '/plugins',
  testId: 'sidebar-plugins',
};

const settings: NavItem = {
  key: 'settings',
  label: '设置',
  shortLabel: '设置',
  to: '/settings',
  icon: Settings2,
  match: (pathname) => pathname === '/settings',
};

/** 7 个一级导航，按芋道式侧栏分为 5 组（不做可折叠组）。 */
export const NAV_GROUPS: NavGroup[] = [
  { key: 'content', label: '资源与聚合', items: [resources, aggregates] },
  { key: 'ai', label: 'AI', items: [ai] },
  { key: 'ops', label: '运行', items: [monitor, logs] },
  { key: 'extensions', label: '扩展', items: [plugins] },
  { key: 'system', label: '系统', items: [settings] },
];

/** 移动底栏保持 6 项平铺顺序。 */
export const NAV_ITEMS: NavItem[] = [resources, aggregates, ai, monitor, logs, settings];

const PAGE_SHORT_NAMES: { match: (pathname: string) => boolean; label: string }[] = [
  { match: (p) => p.startsWith('/plugins/'), label: '插件' },
  { match: (p) => p === '/plugins', label: '插件管理' },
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
  { match: (p) => p === '/ai', label: 'AI 工作台' },
  { match: (p) => p === '/monitor/hosts', label: '监控' },
  { match: (p) => p === '/monitor/services', label: '监控' },
  { match: (p) => p === '/monitor', label: '监控' },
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

/** 全局面包屑：祖先可点，当前页最后且不可点（02-ui §3.2）；插件详情末级可传显示名。 */
export function breadcrumbFor(pathname: string, search: string, pluginLabel?: string): Crumb[] {
  const home: Crumb = { label: '首页', to: '/' };
  if (pathname === '/') return [home, { label: '资源' }];
  return (
    resourceCrumbs(home, pathname) ??
    aggregateCrumbs(home, pathname, search) ??
    runtimeCrumbs(home, pathname) ??
    pluginsCrumbs(home, pathname, pluginLabel) ?? [home, { label: currentPageLabel(pathname) }]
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

function pluginsCrumbs(home: Crumb, pathname: string, pluginLabel?: string): Crumb[] | null {
  if (pathname === '/plugins') return [home, { label: '扩展' }, { label: '插件管理' }];
  if (pathname.startsWith('/plugins/')) {
    return [
      home,
      { label: '扩展' },
      { label: '插件管理', to: '/plugins' },
      { label: pluginLabel ?? '插件' },
    ];
  }
  return null;
}

function runtimeCrumbs(home: Crumb, pathname: string): Crumb[] | null {
  if (pathname === '/ai') return [home, { label: 'AI 工作台' }];
  if (pathname === '/monitor/hosts') {
    return [home, { label: '监控', to: '/monitor' }, { label: '主机' }];
  }
  if (pathname === '/monitor/services') {
    return [home, { label: '监控', to: '/monitor' }, { label: '服务' }];
  }
  if (pathname === '/monitor') return [home, { label: '监控' }];
  if (pathname === '/logs' || pathname === '/stats') return [home, { label: '统计与日志' }];
  if (pathname === '/settings') return [home, { label: '设置' }];
  return null;
}
