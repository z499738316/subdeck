/**
 * 产出详情 / 深链编排（Phase 3 批 3，02-ui §4.6）：
 * 深链 `output` 参数进入即打开产出抽屉（刷新恢复，关闭用 replace 清参）；
 * 界面内主动打开抽屉不写地址；入口元素 ref 供关闭后焦点回归（深链进入时清空，
 * 由页面按 02-ui §4.6.2 回退到条目主体 / 产出段标题 / 工作台按钮）。
 */
import * as React from 'react';
import type { OutputListItem } from './use-outputs';
import type { useWorkbenchUrl } from './use-workbench-url';

export function useOutputViews(url: ReturnType<typeof useWorkbenchUrl>): {
  detailId: number | null;
  openDetail(output: OutputListItem | number, entry?: HTMLElement | null): void;
  closeDetail(): void;
  detailEntryRef: React.RefObject<HTMLElement | null>;
} {
  const [detailId, setDetailId] = React.useState<number | null>(null);
  const detailEntryRef = React.useRef<HTMLElement | null>(null);
  const openDetail = React.useCallback(
    (output: OutputListItem | number, entry?: HTMLElement | null) => {
      setDetailId(typeof output === 'number' ? output : output.id);
      detailEntryRef.current = entry ?? null;
    },
    [],
  );
  const closeDetail = React.useCallback(() => {
    setDetailId(null);
    if (url.outputId !== null) url.openOutput(null);
  }, [url]);
  // 深链 output 参数：进入即打开抽屉；无入口元素（关闭焦点走页面回退）。
  React.useEffect(() => {
    if (url.outputId !== null) {
      detailEntryRef.current = null;
      setDetailId(url.outputId);
    }
  }, [url.outputId]);
  return { detailId, openDetail, closeDetail, detailEntryRef };
}
