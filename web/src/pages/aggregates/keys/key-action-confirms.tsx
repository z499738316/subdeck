/*
 * 密钥危险操作确认（02 §3.4/§4.7）：复制链接 / 轮换 / 停用 / 删除的文案与 checkbox 分支。
 * 文案是纯函数，便于单测覆盖最后一枚、旧密钥、AI/整包分支。
 */
import type { AggregateKeyView } from '@/lib/contracts/generated';
import type { AggregateKind } from '@/pages/aggregates/aggregate-types';
import { ConfirmDialog } from '@/components/common/confirm-dialog';

export type KeyActionKind = 'copy' | 'rotate' | 'disable' | 'delete';

export interface KeyConfirmText {
  title: string;
  description: string;
  requireCheckbox?: string;
}

function forcedKind(kind: AggregateKind): boolean {
  return kind === 'ai' || kind === 'profile';
}

export function copyLinkConfirmText(): KeyConfirmText {
  return {
    title: '复制受保护的链接？',
    description: '链接包含访问密钥，请勿公开分享；复制会写入审计。',
  };
}

export function rotateConfirmText(keyView: AggregateKeyView): KeyConfirmText {
  const legacy = keyView.isLegacy ? '旧默认链接将立即失效。' : '';
  return {
    title: `轮换密钥「${keyView.name}」？`,
    description:
      '旧值立即失效，使用该密钥的客户端需要更新；新值只显示一次。最后使用重置，请求数与配额计数保留。' +
      legacy,
  };
}

export function disableConfirmText(
  keyView: AggregateKeyView,
  isLastEnabled: boolean,
): KeyConfirmText {
  const last = isLastEnabled ? '这是最后一枚启用的密钥；停用后公开链接不可用。' : '';
  return {
    title: `停用密钥「${keyView.name}」？`,
    description:
      '下一次请求立即失败（普通聚合 404，AI 聚合 401）；已在途请求继续完成；可随时重新启用。' +
      last,
  };
}

export function deleteConfirmText(
  keyView: AggregateKeyView,
  options: { kind: AggregateKind; isLastKey: boolean },
): KeyConfirmText {
  const forced = forcedKind(options.kind);
  const last = options.isLastKey
    ? forced
      ? '删除后公开链接不可用（404），直到新建密钥；不可恢复。'
      : '删除后公开链接不再鉴权，匿名可读；不可恢复。'
    : '该密钥立即失效；历史访问日志保留密钥名称；不可恢复。';
  const legacy = keyView.isLegacy ? '旧默认链接将立即失效。' : '';
  return {
    title: `删除密钥「${keyView.name}」？`,
    description: last + legacy,
    requireCheckbox: options.isLastKey
      ? forced
        ? '我了解公开链接将不可用'
        : '我了解公开链接将不再受密钥保护'
      : undefined,
  };
}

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
