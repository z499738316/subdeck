import type { AiChatRequest, AiChatResponse } from '@/lib/contracts/generated';
import type { JsonObject } from '@/lib/types';
import { formatBytes } from '@/lib/format';
import { numberValue, type AiBudgetInfo } from './ai-budget-model';

export type AiChatMessage = AiChatRequest['messages'][number];
export type AiChatResult = AiChatResponse;
export type AiTask = 'chat' | 'diagnose' | 'generate_source';

export interface AiTaskDef {
  value: AiTask;
  label: string;
  hint: string;
  detail: string;
}

export const AI_TASKS: readonly AiTaskDef[] = [
  {
    value: 'chat',
    label: '问答',
    hint: '6 轮 / 12 工具',
    detail: '适合功能咨询、配置思路和日常排查。',
  },
  {
    value: 'diagnose',
    label: '诊断',
    hint: '10 轮 / 20 工具',
    detail: '读取资源与日志，定位配置或运行问题。',
  },
  {
    value: 'generate_source',
    label: '生成源',
    hint: '16 轮 / 30 工具',
    detail: '先抓取、校验，再给出规则、TVBox 或书源提案。',
  },
];

export const DESIRED_KIND_OPTIONS = [
  { value: '', label: '自动判断类型' },
  { value: 'rules', label: '规则（代理 / 净化 / 目录）' },
  { value: 'tvbox_json', label: 'TVBox 源' },
  { value: 'legado_book_source', label: '书源合集' },
  { value: 'raw', label: '通用文件' },
] as const;

const SUGGESTIONS: Record<AiTask, readonly string[]> = {
  chat: [
    '看看我有哪些资源和聚合',
    '最近 24 小时有哪些报错',
    '检查我的 AI 模型端点是否可用',
    'subdeck 有哪些功能？',
    '规则、聚合和资源应该怎么组织？',
  ],
  diagnose: [
    '诊断我最近创建的规则',
    '看看哪些资源和聚合可能配置有误',
    '分析最近的错误日志',
    '检查 TVBox 源里是否有失效站点',
    '为什么我的订阅检查一直失败？',
  ],
  generate_source: [
    '我有一个视频网站，帮我分析并做成 TVBox 源',
    '生成一份常用代理规则集',
    '合并这几条书源并按地址去重',
    '生成一份 Legado 书源净化规则',
    '生成一份通用配置文件',
  ],
};

export interface AiMergeInfo {
  addedSites?: { name?: string }[];
  addedLives?: { name?: string }[];
  skippedSites?: { name?: string }[];
  skippedLives?: { name?: string }[];
  [key: string]: unknown;
}

export interface AiAction extends Record<string, unknown> {
  id: string;
  type?: string;
  summary?: string;
  content?: string;
  resourceId?: number;
  name?: string;
  slug?: string;
  kind?: string;
  ruleType?: string;
  behavior?: string;
  format?: string;
  revision?: number;
  interval?: number;
  description?: string;
  stats?: JsonObject | null;
  warnings?: string[];
  merge?: AiMergeInfo | null;
}

export interface AiProposal {
  summary?: string;
  content?: string;
}

export interface AiNewResource {
  name?: string;
  slug?: string;
  kind?: string;
  ruleType?: string;
  behavior?: string;
  format?: string;
  content?: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: number;
  task?: AiTask;
  proposal?: AiProposal | null;
  newResource?: AiNewResource | null;
  actions: AiAction[];
  steps: JsonObject[];
  budget?: AiBudgetInfo | null;
  model?: string;
  failed?: boolean;
  savedActionIds?: string[];
  createdActionIds?: string[];
  created?: boolean;
}

export function taskLabel(task: AiTask | string | undefined): string {
  return AI_TASKS.find((item) => item.value === task)?.label ?? '问答';
}

export function taskHint(task: AiTask | string | undefined): string {
  return AI_TASKS.find((item) => item.value === task)?.hint ?? AI_TASKS[0].hint;
}

export function suggestionsFor(
  task: AiTask,
  configured: boolean,
  busy: boolean,
  hasHistory: boolean,
): readonly string[] {
  if (!configured || busy || hasHistory) return [];
  return SUGGESTIONS[task].slice(0, 5);
}

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function userMessage(content: string): ChatMessage {
  return {
    id: makeId('user'),
    role: 'user',
    content,
    createdAt: Date.now(),
    actions: [],
    steps: [],
  };
}

function compactContent(value: unknown, max = 12000): string {
  return String(value ?? '').slice(0, max);
}

function assistantActionContext(action: AiAction) {
  return {
    type: action.type,
    summary: action.summary,
    resource: action.name,
    resourceId: action.resourceId,
    stats: action.stats ?? null,
    addedSites: action.merge?.addedSites?.map((site) => site.name),
    skippedSites: action.merge?.skippedSites?.length || undefined,
  };
}

/** 只回传提案摘要和小体积上下文，避免历史内容撑爆请求。 */
export function toApiMessages(messages: ChatMessage[]): AiChatMessage[] {
  return messages
    .filter((message) => message.role === 'user' || !message.failed)
    .slice(-16)
    .map((message) => {
      if (message.role === 'user') return { role: 'user', content: message.content };
      const proposal = message.proposal
        ? { summary: message.proposal.summary, content: compactContent(message.proposal.content) }
        : null;
      const newResource = message.newResource
        ? {
            name: message.newResource.name,
            kind: message.newResource.kind,
            ruleType: message.newResource.ruleType,
            behavior: message.newResource.behavior,
            format: message.newResource.format,
            content: compactContent(message.newResource.content),
          }
        : null;
      return {
        role: 'assistant',
        content: JSON.stringify({
          reply: message.content,
          actions: message.actions.map(assistantActionContext),
          proposal,
          new_resource: newResource,
        }),
      };
    });
}

export function assistantMessage(result: AiChatResult, requestedTask: AiTask): ChatMessage {
  const runtimeTask = (result as AiChatResult & { task?: string }).task;
  const task = AI_TASKS.some((item) => item.value === runtimeTask)
    ? (runtimeTask as AiTask)
    : requestedTask;
  return {
    id: makeId('assistant'),
    role: 'assistant',
    content: result.reply ?? '',
    createdAt: Date.now(),
    task,
    proposal: result.proposal ?? null,
    newResource: result.newResource ?? null,
    actions: Array.isArray(result.actions)
      ? result.actions.map((action, index) => ({
          ...action,
          id: typeof action.id === 'string' ? action.id : makeId(`action-${index}`),
        }))
      : [],
    steps: Array.isArray(result.steps) ? result.steps : [],
    budget: result.budget ? (result.budget as AiBudgetInfo) : null,
    model: result.model ?? '',
  };
}

export function failedMessage(error: unknown, task: AiTask): ChatMessage {
  return {
    id: makeId('failed'),
    role: 'assistant',
    content: chatErrorMessage(error),
    createdAt: Date.now(),
    task,
    failed: true,
    actions: [],
    steps: [],
  };
}

function chatErrorMessage(error: unknown): string {
  const status = (error as { status?: number } | null)?.status;
  const base = error instanceof Error ? error.message || 'AI 请求失败' : 'AI 请求失败';
  const timedOut = status === 504 || status === 408 || /timeout|超时/i.test(base);
  return timedOut
    ? `${base}\n\n任务超时，已完成部分见上方时间线。可继续对话，或改用「诊断」缩小范围。`
    : base;
}

export function isAbortError(error: unknown): boolean {
  if (error instanceof Error && error.name === 'AbortError') return true;
  const view = error as { code?: unknown } | null | undefined;
  return view?.code === 'aborted';
}

export function lastUserIndex(messages: ChatMessage[]): number {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index].role === 'user') return index;
  }
  return -1;
}

export function contentSize(text: string | undefined): string {
  return formatBytes(new Blob([text ?? '']).size);
}

export function truncatePreview(text: string | undefined, max = 6000): string {
  const value = String(text ?? '');
  if (value.length <= max) return value;
  return `${value.slice(0, max)}\n\n…（预览已截断）`;
}

export interface CreateSource {
  name?: string;
  slug?: string;
  kind?: string;
  ruleType?: string;
  behavior?: string;
  format?: string;
  content?: string;
  interval?: number;
  description?: string;
}

export function createPayload(source: CreateSource): JsonObject {
  // 3.0 POST /resources 是 strict schema：accessToken/origin 已删除，
  // AI 来源由服务端审计记录，不再作为未定义 body 字段传递。
  const payload: JsonObject = {
    name: source.name,
    slug: source.slug,
    kind: source.kind,
    interval: source.interval || 86400,
    description: source.description || '由 AI 生成',
    content: source.content,
    enabled: true,
  };
  // 服务端对非规则提案返回 ruleType:''（且 behavior/format 只对代理规则有意义）；
  // 空串不是合法枚举会 422，因此只为规则提案发送条件字段。
  if (source.kind === 'rules' && source.ruleType) payload.ruleType = source.ruleType;
  if (source.kind === 'rules' && source.ruleType === 'proxy') {
    if (source.behavior) payload.behavior = source.behavior;
    if (source.format) payload.format = source.format;
  }
  return payload;
}

export function kindLabel(kind: string | undefined, ruleType?: string): string {
  if (kind === 'rules') {
    if (ruleType === 'replace') return '书源净化规则';
    if (ruleType === 'toc') return '书源目录规则';
    return '代理规则';
  }
  if (kind === 'tvbox_json') return 'TVBox 源';
  if (kind === 'legado_book_source') return '书源合集';
  if (kind === 'raw') return '通用文件';
  return kind || '未指定类型';
}

export function mergeNames(action: AiAction): { added: string[]; skipped: string[] } {
  const merge = action.merge;
  if (!merge) return { added: [], skipped: [] };
  const names = (items?: { name?: string }[]) =>
    (items ?? []).map((item) => item.name ?? '').filter(Boolean);
  return {
    added: [...names(merge.addedSites), ...names(merge.addedLives)],
    skipped: [...names(merge.skippedSites), ...names(merge.skippedLives)],
  };
}

export function actionStats(action: AiAction): string[] {
  const stats = action.stats ?? {};
  const parts: string[] = [];
  if (Number.isFinite(Number(stats.sites))) parts.push(`${numberValue(stats.sites)} 个站点`);
  if (numberValue(stats.lives) > 0) parts.push(`${numberValue(stats.lives)} 个直播`);
  if (numberValue(stats.urls) > 0) parts.push(`${numberValue(stats.urls)} 个子源`);
  if (action.merge) {
    const { added, skipped } = mergeNames(action);
    parts.push(`新增 ${added.length} 站点`);
    if (action.merge.addedLives?.length) parts.push(`新增 ${action.merge.addedLives.length} 直播`);
    if (skipped.length) parts.push(`跳过 ${skipped.length} 个重复`);
  }
  return parts;
}

export function actionWarnings(action: AiAction): string[] {
  return Array.isArray(action.warnings)
    ? action.warnings.map((warning) => String(warning)).filter(Boolean)
    : [];
}

export function actionTitle(action: AiAction): string {
  return action.type === 'create' ? '新配置提案' : '修改提案';
}

export function isSaved(message: ChatMessage, action: AiAction): boolean {
  return Boolean(message.savedActionIds?.includes(action.id));
}

export function isCreated(message: ChatMessage, action: AiAction): boolean {
  return Boolean(message.createdActionIds?.includes(action.id));
}
