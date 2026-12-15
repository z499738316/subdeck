/*
 * 密钥危险操作确认弹窗（02 §3.4/§4.7）：文案来自 key-confirm-text 纯函数。
 */
import type { AggregateKeyView } from '@/lib/contracts/generated';
import type { AggregateKind } from '@/pages/aggregates/aggregate-types';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import {
  copyLinkConfirmText,
  deleteConfirmText,
  disableConfirmText,
  rotateConfirmText,
  type KeyActionKind,
  type KeyConfirmText,
} from './key-confirm-text';

export interface KeyActionConfirmDialogProps {
  action: KeyActionKind | null;
  keyView: AggregateKeyView | null;
  kind: AggregateKind;
  isLastKey: boolean;
  isLastEnabled: boolean;
  loading: boolean;
  error: string | null;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}

function confirmTextFor(
  action: KeyActionKind,
  keyView: AggregateKeyView,
  kind: AggregateKind,
  isLastKey: boolean,
  isLastEnabled: boolean,
): KeyConfirmText {
  if (action === 'copy') return copyLinkConfirmText();
  if (action === 'rotate') return rotateConfirmText(keyView);
  if (action === 'disable') return disableConfirmText(keyView, isLastEnabled);
  return deleteConfirmText(keyView, { kind, isLastKey });
}

export function KeyActionConfirmDialog({
  action,
  keyView,
  kind,
  isLastKey,
  isLastEnabled,
  loading,
  error,
  onOpenChange,
  onConfirm,
}: KeyActionConfirmDialogProps) {
  if (!action || !keyView) return null;
  const text = confirmTextFor(action, keyView, kind, isLastKey, isLastEnabled);
  return (
    <ConfirmDialog
      open
      onOpenChange={onOpenChange}
      title={text.title}
      description={text.description}
      tone={action === 'copy' ? 'default' : 'danger'}
      confirmLabel={
        action === 'copy'
          ? '复制链接'
          : action === 'delete'
            ? '删除密钥'
            : action === 'rotate'
              ? '轮换密钥'
              : '停用密钥'
      }
      requireCheckbox={text.requireCheckbox}
      loading={loading}
      error={error}
      onConfirm={onConfirm}
    />
  );
}
