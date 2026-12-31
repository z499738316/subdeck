/*
 * 订阅链接弹窗的操作组与固定/底部入口：
 * - LinkActionGroup：「复制 → 二维码」并排（复制按钮零改动，DOM 与 Tab 顺序一致）；
 * - FixedLink：非订阅、非规则聚合的固定链接；
 * - FooterActions：弹窗底部总复制 + 二维码（所有聚合类型）。
 */
import type { ReactNode } from 'react';
import { ProtectedCopyButton } from '@/components/common/copy-button';
import type { ProtectedCopyController } from '@/components/common/use-protected-copy';
import type { ButtonProps } from '@/components/ui/button';
import type { AggregateLinkRequest } from '@/lib/contracts/generated';
import type { Aggregate } from './aggregate-types';
import { AggregateLinkQrButton } from './aggregate-link-qr-button';
import { InlineNote } from './ui-bits';
import { useAggregateLinkCopy } from './use-aggregate-link-copy';

const EMPTY_REQUEST: AggregateLinkRequest = {};

export interface LinkActionGroupProps {
  copy: ProtectedCopyController;
  protectedLabel: string;
  publicLabel?: string;
  objectLabel?: string;
  variant?: ButtonProps['variant'];
  copyTestId?: string;
  qr: ReactNode;
}

export function LinkActionGroup({
  copy,
  protectedLabel,
  publicLabel,
  objectLabel,
  variant,
  copyTestId,
  qr,
}: LinkActionGroupProps) {
  return (
    <span className="flex flex-wrap items-start gap-2">
      <ProtectedCopyButton
        copy={copy}
        objectLabel={objectLabel}
        protectedLabel={protectedLabel}
        publicLabel={publicLabel}
        variant={variant}
        data-testid={copyTestId}
      />
      {qr}
    </span>
  );
}

export function FixedLink({ aggregate }: { aggregate: Aggregate }) {
  const copy = useAggregateLinkCopy(aggregate);
  const protectedMode = aggregate.hasAccessToken === true;
  return (
    <div className="flex flex-col gap-3">
      <InlineNote>该类型只有固定公开链接，可直接复制或交给客户端使用。</InlineNote>
      <div className="break-all rounded-sm border border-border-soft bg-surface-sunken p-3 font-mono text-body">
        {aggregate.publicPath || '暂无公开路径'}
      </div>
      <div>
        <LinkActionGroup
          copy={copy}
          protectedLabel="复制链接"
          publicLabel="复制链接"
          variant="secondary"
          qr={
            <AggregateLinkQrButton
              aggregate={aggregate}
              request={EMPTY_REQUEST}
              protectedMode={protectedMode}
              objectLabel={aggregate.name}
              description={`聚合：${aggregate.name}`}
              testId="action-qr-fixed"
            />
          }
        />
      </div>
    </div>
  );
}

export function FooterActions({ aggregate }: { aggregate: Aggregate }) {
  const copy = useAggregateLinkCopy(aggregate);
  const protectedMode = aggregate.hasAccessToken === true;
  return (
    <LinkActionGroup
      copy={copy}
      protectedLabel="复制受保护链接"
      publicLabel="复制公开地址（不含密钥）"
      variant="primary"
      qr={
        <AggregateLinkQrButton
          aggregate={aggregate}
          request={EMPTY_REQUEST}
          protectedMode={protectedMode}
          objectLabel={protectedMode ? '受保护链接' : '公开地址'}
          description="默认链接"
          testId="action-qr-default"
        />
      }
    />
  );
}
