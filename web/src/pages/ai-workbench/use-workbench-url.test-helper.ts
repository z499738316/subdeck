/**
 * use-workbench-url 测试探针（批次 3）：MemoryRouter 包裹下直接读 hook 返回值。
 */
import { useWorkbenchUrl, type WorkbenchUrlState } from './use-workbench-url';

export function useWorkbenchUrlProbe(): WorkbenchUrlState & {
  selectConversation(id: number | null): void;
  focusRun(runId: number | null): void;
  openTrigger(triggerId: number | null): void;
  focusProposal(proposalId: number | null): void;
} {
  return useWorkbenchUrl();
}
