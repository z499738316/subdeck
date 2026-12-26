/**
 * 地址参数读写（批次 4，02-ui L5/§4.1/T22-04）：conversation 与 run 为正整数，
 * 非法静默剔除；抽屉开关不进地址（瞬态界面，避免移动端返回键陷阱）。
 */
import * as React from 'react';
import { useSearchParams } from 'react-router-dom';

export interface WorkbenchUrlState {
  conversationId: number | null;
  runId: number | null;
}

function parsePositiveInt(value: string | null): number | null {
  if (value === null || !/^\d{1,12}$/.test(value)) return null;
  const parsed = Number(value);
  return parsed >= 1 ? parsed : null;
}

export function useWorkbenchUrl(): WorkbenchUrlState & {
  selectConversation(id: number | null): void;
  focusRun(runId: number | null): void;
} {
  const [params, setParams] = useSearchParams();
  const conversationId = parsePositiveInt(params.get('conversation'));
  const runId = parsePositiveInt(params.get('run'));
  const selectConversation = React.useCallback(
    (id: number | null) => {
      setParams(
        (previous) => {
          const next = new URLSearchParams(previous);
          if (id === null) next.delete('conversation');
          else next.set('conversation', String(id));
          next.delete('run');
          return next;
        },
        { replace: true },
      );
    },
    [setParams],
  );
  const focusRun = React.useCallback(
    (id: number | null) => {
      setParams(
        (previous) => {
          const next = new URLSearchParams(previous);
          if (id === null) next.delete('run');
          else next.set('run', String(id));
          return next;
        },
        { replace: true },
      );
    },
    [setParams],
  );
  return { conversationId, runId, selectConversation, focusRun };
}
