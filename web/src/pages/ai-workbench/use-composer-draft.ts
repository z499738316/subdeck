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
]);

export interface PrefillRequest {
  prefix: string;
  reference: Reference | null;
}

/** 预填规则：同前缀不重复、另一种提案前缀替换、否则前置追加。 */
export function applyPrefill(current: string, prefix: string): string {
  if (current.startsWith(prefix)) return current;
  const replaced = current
    .replace(/^修改提案 PB-\d{6}：/, '')
    .replace(/^重新生成提案 PB-\d{6}：/, '');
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

/** 从提案标题里取书名号内的对象名；取不到返回 null（02-ui §6.7）。 */
export function objectNameFromTitle(title: string): string | null {
  const match = /「([^」]{1,80})」/.exec(title);
  return match ? match[1] : null;
}
