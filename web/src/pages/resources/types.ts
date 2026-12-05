import type { ResourceView } from '@/lib/contracts/generated';

/**
 * 资源编辑器契约（R1 契约冻结）。
 * - 路由分发由 resource-editor-route.tsx 负责加载与 404/错误态。
 * - 普通/OPML 编辑器与 AI 模型编辑器都接收同一份 props。
 * - 两个编辑器不得修改路由或共享文件；保存后调用 reload() 刷新资源。
 */
export interface ResourceEditorPageProps {
  resource: ResourceView;
  reload: () => Promise<unknown>;
}

/** 辅助弹窗/面板契约（resource-editor-aux worker 实现，core 只读引用）。 */
export interface ResourceVersionsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  resourceId: number;
  onRestored?: () => void;
}

export interface RuleFormatDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  resource: ResourceView;
}

export interface ResourceAuxPanelProps {
  resource: ResourceView;
}
