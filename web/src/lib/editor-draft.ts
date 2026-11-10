export interface MemoryDraft {
  content: string;
  savedAt: number;
  autoApply?: boolean;
}

/*
 * D-3：草稿只保存在当前页面进程内存，绝不写 localStorage/sessionStorage/IndexedDB。
 * 键为资源 id；刷新页面即清空，符合“记忆中恢复、重启即丢弃”。
 * autoApply 仅用于 AI 助手“应用到编辑器”：进入编辑器后直接回填，不落库。
 */
const drafts = new Map<string, MemoryDraft>();

function keyOf(resourceId: number | string): string {
  return String(resourceId);
}

export function saveMemoryDraft(
  resourceId: number | string,
  content: string,
  options: { autoApply?: boolean } = {},
): void {
  drafts.set(keyOf(resourceId), {
    content,
    savedAt: Date.now(),
    autoApply: options.autoApply === true,
  });
}

export function readMemoryDraft(resourceId: number | string): MemoryDraft | null {
  return drafts.get(keyOf(resourceId)) ?? null;
}

export function clearMemoryDraft(resourceId: number | string): void {
  drafts.delete(keyOf(resourceId));
}
