/**
 * 角色弹窗类型（Phase 4 批 5）：创建 / 编辑模式与回调；供弹窗、字段与保存拆分子模块引用。
 */
import type { AiWorkbenchRoleItem } from '@/lib/contracts/generated';

export type RoleDialogMode = { kind: 'create' } | { kind: 'edit'; role: AiWorkbenchRoleItem };

export interface RoleDialogProps {
  mode: RoleDialogMode;
  onClose(): void;
  onDone(message: string): void;
}
