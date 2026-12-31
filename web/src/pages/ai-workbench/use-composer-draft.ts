/**
 * 输入草稿、预填与引用（批次 4，02-ui §6.2）：按会话保存在内存（不写本地存储，
 * T22-05）；预填规则——不覆盖已有文字、同前缀去重、换前缀替换（E4 复用）。
 */
import * as React from 'react';

/** 引用只提交类型与 id（T17-09：名称只显示不提交）。 */
export interface Reference {
  type: string;
  id: string;
  label: string;
}

const REFERENCE_TYPES = new Set([
  'resource',
  'aggregate',
  'subscription',
  'monitor',
  'maintenance_window',
  'status_event',
  // 触发器（批次 3）：启停 / 在对话中修改预填引用（服务端白名单同步加 trigger）。
  'trigger',
  // 产出（Phase 3 批 3）：启停 / 在对话中修改预填引用（服务端白名单同步加 output）。
  'output',
]);

export interface PrefillRequest {
  prefix: string;
  reference: Reference | null;
}

/**
 * 预填前缀族（批次 3 扩展，02-ui §4.8；Phase 3 批 3 再扩产出四条）：同前缀不重复、
 * 任一已知前缀替换、否则前置追加。
 * 前缀族：修改提案 / 重新生成提案（两条）+ 新建触发器 / 停用触发器「名」 / 启用触发
 * 器「名」 / 修改触发器「名」（批次 3 四条）+ 新建产出 / 停用产出「名」 / 启用产出「名」 /
 * 修改产出「名」（Phase 3 批 3 四条）。
 */
const PREFILL_PREFIX_PATTERNS: readonly RegExp[] = [
  /^修改提案 PB-\d{6}：/,
  /^重新生成提案 PB-\d{6}：/,
  /^新建触发器：/,
  /^停用触发器「[^」]*」：/,
  /^启用触发器「[^」]*」：/,
  /^修改触发器「[^」]*」：/,
  /^新建产出：/,
  /^停用产出「[^」]*」：/,
  /^启用产出「[^」]*」：/,
  /^修改产出「[^」]*」：/,
  /^采用产出「[^」]*」的取证草稿为正文：/,
];

/** 预填规则：同前缀不重复、任一已知前缀替换、否则前置追加。 */
export function applyPrefill(current: string, prefix: string): string {
  if (current.startsWith(prefix)) return current;
  let replaced = current;
  for (const pattern of PREFILL_PREFIX_PATTERNS) {
    if (pattern.test(replaced)) {
      replaced = replaced.replace(pattern, '');
      break;
    }
  }
  return `${prefix}${replaced}`;
}

export function useComposerDraft(conversationId: number | null): {
  draft: string;
  setDraft(value: string): void;
  reference: Reference | null;
  setReference(reference: Reference | null): void;
  prefill(request: PrefillRequest): void;
  clear(): void;
} {
  const draftsRef = React.useRef(new Map<number, string>());
  const [draft, setDraftState] = React.useState('');
  const [reference, setReference] = React.useState<Reference | null>(null);
  React.useEffect(() => {
    setDraftState(conversationId === null ? '' : (draftsRef.current.get(conversationId) ?? ''));
    setReference(null);
  }, [conversationId]);
  const setDraft = React.useCallback(
    (value: string) => {
      setDraftState(value);
      if (conversationId !== null) draftsRef.current.set(conversationId, value);
    },
    [conversationId],
  );
  const prefill = React.useCallback(
    (request: PrefillRequest) => {
      setDraft(applyPrefill(draftsRef.current.get(conversationId ?? -1) ?? '', request.prefix));
      if (request.reference !== null && REFERENCE_TYPES.has(request.reference.type)) {
        setReference(request.reference);
      }
    },
    [conversationId, setDraft],
  );
  const clear = React.useCallback(() => {
    setDraft('');
    setReference(null);
  }, [setDraft]);
  return { draft, setDraft, reference, setReference, prefill, clear };
}

/** 后端 buildTitle 的动词封闭集合（与提案创建 buildTitle 一致）。 */
const TITLE_VERBS = ['新建', '修改', '删除', '启停', '合并', '批量', '配置', '回滚'] as const;
const TITLE_GRAMMAR = /^提案\s+\S+\s+·\s+(\S+)\s+(.+)$/;

/** 从提案标题取对象名（02-ui §5.2）：书名号优先 → 标题文法（动词封闭集合）→ null。 */
export function objectNameFromTitle(title: string): string | null {
  const quoted = /「([^」]{1,80})」/.exec(title);
  if (quoted) return quoted[1];
  const match = TITLE_GRAMMAR.exec(title.trim());
  if (match && (TITLE_VERBS as readonly string[]).includes(match[1])) {
    const name = match[2].trim();
    return name === '' ? null : name;
  }
  return null;
}
