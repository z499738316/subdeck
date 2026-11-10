import { isRecord } from '@/lib/utils';
import type { AccessTargetType } from './types';

export type WizardTabId = 'mihomo' | 'tvbox' | 'legado' | 'claude' | 'opml';
export type GuideCopyKind = 'link' | 'token' | 'snippet';

export interface WizardTab {
  id: WizardTabId;
  label: string;
  scenario: string;
}

export const WIZARD_TABS: WizardTab[] = [
  { id: 'mihomo', label: 'mihomo / Nikki', scenario: '代理订阅、规则集与整包配置' },
  { id: 'tvbox', label: 'TVBox', scenario: 'TVBox 影视配置' },
  { id: 'legado', label: 'Legado', scenario: '书源合集与阅读订阅' },
  { id: 'claude', label: 'Claude Code / CC Switch', scenario: 'AI 聚合网关' },
  { id: 'opml', label: 'FreshRSS / AntennaPod', scenario: 'OPML 订阅清单' },
];

export interface ClientGuideData {
  entityType: string;
  entityId: number;
  entityKind: string;
  name: string;
  enabled: boolean;
  available: boolean;
  notice: string;
  clientType: string;
  tabLabel: string;
  scenario: string;
  steps: string[];
  publicPath: string;
  hasAccessToken: boolean;
  maskedUrl: string;
  snippetMasked: string;
}

function asText(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asNumber(value: unknown, fallback = 0): number {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

/** 后端 guide 接口实际返回 `{ guide: {...} }`，共享 api 类型未包一层，这里两种都兼容。 */
export function normalizeClientGuide(raw: unknown): ClientGuideData {
  const source = isRecord(raw) ? raw : {};
  const guide = isRecord(source.guide) ? source.guide : source;
  const steps = Array.isArray(guide.steps)
    ? guide.steps.map((item) => asText(item)).filter(Boolean)
    : [];
  return {
    entityType: asText(guide.entityType),
    entityId: asNumber(guide.entityId),
    entityKind: asText(guide.entityKind),
    name: asText(guide.name),
    enabled: guide.enabled === true,
    available: guide.available === true,
    notice: asText(guide.notice),
    clientType: asText(guide.clientType),
    tabLabel: asText(guide.tabLabel),
    scenario: asText(guide.scenario),
    steps,
    publicPath: asText(guide.publicPath),
    hasAccessToken: guide.hasAccessToken === true,
    maskedUrl: asText(guide.maskedUrl),
    snippetMasked: asText(guide.snippetMasked),
  };
}

export function guideRequestType(targetType: AccessTargetType): 'resource' | 'aggregate' {
  return targetType === 'aggregate' ? 'aggregate' : 'resource';
}

export function wizardTab(clientType: string): WizardTab | null {
  return WIZARD_TABS.find((tab) => tab.id === clientType) ?? null;
}

export function primaryTabLabel(guide: ClientGuideData): string {
  return wizardTab(guide.clientType)?.label || guide.tabLabel || guide.clientType || '未知';
}

export function copyKindLabel(kind: GuideCopyKind): string {
  if (kind === 'token') return '访问密钥';
  if (kind === 'snippet') return '接入片段';
  return '完整链接';
}

export function copyConfirmText(kind: GuideCopyKind): string {
  if (kind === 'token') return '访问密钥只写入剪贴板，不会显示在页面上或写入日志。';
  if (kind === 'snippet') return '片段包含完整访问密钥，请勿公开分享。';
  return '链接包含访问密钥，请勿公开分享；完整值只写入剪贴板。';
}
