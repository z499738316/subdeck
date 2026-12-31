/**
 * use-workbench-url 测试探针（批次 3；Phase 3 批 3 暴露 outputId / openOutput；
 * 4.38.0 遗留清尾追加 openResult 与 search 读取）。
 */
import { useLocation } from 'react-router-dom';
import { useWorkbenchUrl } from './use-workbench-url';

export function useWorkbenchUrlProbe(): ReturnType<typeof useWorkbenchUrl> {
  return useWorkbenchUrl();
}

export function useWorkbenchUrlSearchProbe(): ReturnType<typeof useWorkbenchUrl> & {
  search: string;
} {
  return { ...useWorkbenchUrl(), search: useLocation().search };
}
