/**
 * use-workbench-url 测试探针（批次 3；Phase 3 批 3 暴露 outputId / openOutput）：
 * MemoryRouter 包裹下直接读 hook 返回值。
 */
import { useWorkbenchUrl } from './use-workbench-url';

export function useWorkbenchUrlProbe(): ReturnType<typeof useWorkbenchUrl> {
  return useWorkbenchUrl();
}
