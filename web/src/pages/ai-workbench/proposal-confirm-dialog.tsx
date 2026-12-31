/**
 * 提案二次确认弹窗（批次 4，T18-01/02，警告框）：确认值只由弹窗确认按钮的点击
 * 产生（绑定提案 id 与版本号、用后即弃）；取消为初始焦点；任何失败重试都不自动
 * 补确认。拆分自 proposal-actions.tsx（批次 4 收尾，只挪结构）。
 */
import * as React from 'react';
import {
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import * as AlertDialogPrimitive from '@radix-ui/react-alert-dialog';
import { Button } from '@/components/ui/button';
import { TruncationNote } from '@/components/common/truncation-note';
import { objectNameFromTitle } from './use-composer-draft';
import { buttonStyleClass } from './workbench-model';
import type { PrimaryStyle, ProposalView } from './workbench-model';
import { rollbackViewOf } from './proposal-rollback-model';
import {
  TVBOX_RECOVERY_SENTENCE,
  tvboxResourceName,
  tvboxViewOf,
  type TvboxView,
} from './proposal-tvbox-model';
import { TvboxBlockList } from './proposal-tvbox-content';
import { TruncationNote as TvboxWarnNote } from '@/components/common/truncation-note';

export interface ProposalConfirmDialogProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  proposal: ProposalView;
  primaryLabel: string;
  style: PrimaryStyle;
  /** 打开弹窗时携带的确认值（提案 id + 版本号），确认时校验后用后即弃。 */
  confirmRef: React.RefObject<{ id: number; revision: number } | null>;
  /** 弹窗确认按钮点击（confirm=true 的提交）。 */
  onConfirm(): void;
  /** Esc / 关闭后焦点回到主按钮（02-ui §7 键盘路径；缺省交给 Radix 处理）。 */
  returnFocusRef?: React.RefObject<HTMLElement | null>;
}

type RollbackView = NonNullable<ReturnType<typeof rollbackViewOf>>;

function rollbackConfirmBody(rollback: RollbackView | null): string | null {
  if (rollback === null) return null;
  if (rollback.objectType === 'aggregate') {
    const base =
      '执行后内容替换为该版本并记录为新的恢复版本；访问密钥与 AI 预算保持当前值；执行结果写入审计';
    if (rollback.objectKind === 'profile') return `${base}；执行后会重建订阅链接并对账订阅`;
    if (rollback.objectKind === 'substore') return `${base}；执行后同步 Sub-Store`;
    return base;
  }
  return '执行后内容替换为该版本并记录为新的恢复版本；执行结果写入审计';
}

function tvboxDialogTitle(
  view: TvboxView,
  proposal: ProposalView,
  primaryLabel: string,
  objectName: string,
): string {
  if (view.type === 'remove') {
    return `确认删除「${tvboxResourceName(proposal.title)}」中的 ${view.removedSites.length} 个站点？`;
  }
  return `${primaryLabel}「${objectName}」？`;
}

function TvboxConfirmDescription({
  view,
  proposal,
}: {
  view: TvboxView;
  proposal: ProposalView;
}): React.ReactElement {
  const duplicateLines = view.type === 'remove' ? view.duplicateNames : [];
  const nameOnly = view.type === 'remove' && view.nameOnly;
  return (
    <AlertDialogDescription asChild>
      <div className="space-y-2">
        <p>{proposal.summary}</p>
        <p>{TVBOX_RECOVERY_SENTENCE}</p>
        {nameOnly ? (
          <div>
            <TvboxWarnNote testId="proposal-tvbox-confirm-warn">
              只按名称匹配，重名站点会同时删除
            </TvboxWarnNote>
          </div>
        ) : null}
        {duplicateLines.length > 0 ? (
          <div className="space-y-0.5 text-meta text-muted" data-testid="proposal-tvbox-duplicates">
            <p>重名站点（{duplicateLines.length} 行）</p>
            {duplicateLines.map((item, index) => (
              <p key={index} className="break-words">
                {item.name} · 站点标识 {item.alias}
              </p>
            ))}
          </div>
        ) : null}
        <TvboxBlockList
          view={view}
          ariaLabel={view.type === 'merge' ? '将合并的站点' : '将删除的站点'}
        />
      </div>
    </AlertDialogDescription>
  );
}

function confirmBodyText(proposal: ProposalView, rollback: RollbackView | null): string {
  const rollbackBody = rollbackConfirmBody(rollback);
  if (rollbackBody !== null) return rollbackBody;
  if (proposal.risk === 'delete' || proposal.kind === 'delete') {
    return '删除后无法在界面撤销；删除前保留快照，用于审计和人工恢复';
  }
  return '确认后立即执行，执行结果写入审计';
}

function ConfirmDescription({
  proposal,
  bodyText,
  rollback,
}: {
  proposal: ProposalView;
  bodyText: string;
  rollback: RollbackView | null;
}): React.ReactElement {
  return (
    <AlertDialogDescription asChild>
      <div>
        <p className={rollback === null ? 'line-clamp-2' : ''}>{proposal.summary}</p>
        <p className="mt-1">{bodyText}</p>
        {rollback !== null && rollback.currentRecorded === false ? (
          <div className="mt-1">
            <TruncationNote testId="proposal-confirm-rollback-warn">
              回滚前内容未留版本记录，执行后无法回到当前内容
            </TruncationNote>
          </div>
        ) : null}
      </div>
    </AlertDialogDescription>
  );
}

function ProposalConfirmButtons({
  proposal,
  primaryLabel,
  style,
  confirmRef,
  onOpenChange,
  onConfirm,
}: {
  proposal: ProposalView;
  primaryLabel: string;
  style: PrimaryStyle;
  confirmRef: React.RefObject<{ id: number; revision: number } | null>;
  onOpenChange(open: boolean): void;
  onConfirm(): void;
}): React.ReactElement {
  return (
    <div className="mt-1 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
      <AlertDialogCancel asChild>
        <Button variant="secondary" className="h-10 max-lg:h-11">
          取消
        </Button>
      </AlertDialogCancel>
      <AlertDialogAction asChild>
        <Button
          variant="secondary"
          className={`h-10 max-lg:h-11 ${buttonStyleClass(style)}`}
          data-testid="proposal-confirm-accept"
          onClick={(event) => {
            // 确认值只在这里产生（闭包局部变量），绑定提案 id 与版本号，用后即弃。
            const bound = confirmRef.current;
            event.preventDefault();
            onOpenChange(false);
            if (bound === null || bound.id !== proposal.id) return;
            onConfirm();
          }}
        >
          {primaryLabel}
        </Button>
      </AlertDialogAction>
    </div>
  );
}

export function ProposalConfirmDialog({
  open,
  onOpenChange,
  proposal,
  primaryLabel,
  style,
  confirmRef,
  onConfirm,
  returnFocusRef,
}: ProposalConfirmDialogProps): React.ReactElement {
  const objectName =
    objectNameFromTitle(proposal.title) ??
    (proposal.title === undefined || proposal.title === '' ? proposal.number : proposal.title);
  const rollback = rollbackViewOf(proposal);
  const tvbox = tvboxViewOf(proposal);
  const bodyText = confirmBodyText(proposal, rollback);
  const title = tvbox
    ? tvboxDialogTitle(tvbox, proposal, primaryLabel, objectName)
    : `${primaryLabel}「${objectName}」？`;
  return (
    <AlertDialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent
        data-testid="proposal-confirm-dialog"
        onCloseAutoFocus={(event) => {
          const target = returnFocusRef?.current ?? null;
          if (target === null) return;
          event.preventDefault();
          target.focus();
        }}
      >
        <AlertDialogTitle>{title}</AlertDialogTitle>
        {tvbox ? (
          <TvboxConfirmDescription view={tvbox} proposal={proposal} />
        ) : (
          <ConfirmDescription proposal={proposal} bodyText={bodyText} rollback={rollback} />
        )}
        <ProposalConfirmButtons
          proposal={proposal}
          primaryLabel={primaryLabel}
          style={style}
          confirmRef={confirmRef}
          onOpenChange={onOpenChange}
          onConfirm={onConfirm}
        />
      </AlertDialogContent>
    </AlertDialogPrimitive.Root>
  );
}
