/**
 * 运行工具调用加载 hook（批次 4 收尾拆分，02-ui §6.6）：展开详情时按需拉取
 * 最近 20 条工具调用；已加载或在途不重复拉取。拆分自 run-card.tsx（只挪结构）。
 */
import * as React from 'react';
import type { ToolRow } from './use-run-stream';

export interface RunToolsState {
  toolRows: ToolRow[] | null;
  toolsLoading: boolean;
  toolsFailed: boolean;
  loadTools(): void;
}

export function useRunTools(runId: number): RunToolsState {
  const [toolRows, setToolRows] = React.useState<ToolRow[] | null>(null);
  const [toolsLoading, setToolsLoading] = React.useState(false);
  const [toolsFailed, setToolsFailed] = React.useState(false);
  const loadTools = React.useCallback(() => {
    if (toolRows !== null || toolsLoading) return;
    setToolsLoading(true);
    void import('@/lib/api/ai-workbench').then(({ aiWorkbenchApi }) =>
      aiWorkbenchApi
        .toolCalls(runId, { limit: 20 })
        .then((response) => {
          setToolRows(
            response.data.map((row) => ({
              seq: row.seq,
              call: row.call,
              tool: row.tool,
              argSummary:
                typeof (row.summary as Record<string, unknown> | null)?.summary === 'string'
                  ? String((row.summary as Record<string, unknown>).summary)
                  : '',
              ok: row.ok,
              resultSummary: row.hint ?? '',
              durationMs: row.durationMs,
              failure: row.failure,
              source: typeof row.source === 'string' ? row.source : null,
              shape:
                row.summary && typeof row.summary === 'object' && !Array.isArray(row.summary)
                  ? (row.summary as Record<string, unknown>)
                  : null,
            })),
          );
          setToolsFailed(false);
        })
        .catch(() => setToolsFailed(true))
        .finally(() => setToolsLoading(false)),
    );
  }, [runId, toolRows, toolsLoading]);
  return { toolRows, toolsLoading, toolsFailed, loadTools };
}
