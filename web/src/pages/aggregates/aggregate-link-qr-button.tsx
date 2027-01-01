/*
 * 二维码入口按钮：图标按钮 + 受保护二次确认 + 二维码弹层。
 * 按钮可访问名/title 为「显示二维码：<对象名>」；受保护判定与相邻复制入口一致。
 */
import * as React from 'react';
import { QrCode } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { QrCodeDialog } from '@/components/common/qr-code-dialog';
import type { AggregateLinkRequest } from '@/lib/contracts/generated';
import type { Aggregate } from './aggregate-types';
import { useAggregateLinkQr } from './use-aggregate-link-qr';

export interface AggregateLinkQrButtonProps {
  aggregate: Aggregate | null | undefined;
  /** 与相邻复制入口完全相同的链接请求参数。 */
  request: AggregateLinkRequest;
  protectedMode: boolean;
  /** 仅对象名：按钮「显示二维码：<对象名>」与图像「订阅链接二维码：<对象名>」。 */
  objectLabel: string;
  /** 弹层对象说明行（格式：… / 完整配置 · … / 聚合：… / 默认链接）。 */
  description: string;
  testId: string;
}

function QrTriggerButton({
  buttonRef,
  ariaLabel,
  disabledReason,
  reasonId,
  loading,
  disabled,
  onClick,
  testId,
}: {
  buttonRef: React.RefObject<HTMLButtonElement | null>;
  ariaLabel: string;
  disabledReason: string;
  reasonId: string;
  loading: boolean;
  disabled: boolean;
  onClick: () => void;
  testId: string;
}) {
  return (
    <>
      <Button
        ref={buttonRef}
        type="button"
        variant="secondary"
        size="md"
        loading={loading}
        className="w-9 px-0 max-lg:h-11 max-lg:w-11"
        aria-label={ariaLabel}
        aria-describedby={disabledReason ? reasonId : undefined}
        title={disabledReason || ariaLabel}
        disabled={disabled}
        onClick={onClick}
        data-testid={testId}
      >
        {loading ? null : <QrCode aria-hidden className="size-4" />}
      </Button>
      {disabledReason ? (
        <span id={reasonId} className="sr-only">
          {disabledReason}
        </span>
      ) : null}
    </>
  );
}

function ProtectedQrConfirm({
  open,
  onOpenChange,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}) {
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title="显示受保护链接的二维码？"
      description={
        <>
          二维码包含
          <strong className="font-semibold text-warn">访问密钥</strong>
          ，扫码即可读取完整链接，请勿截图、拍照或公开分享。
        </>
      }
      confirmLabel="显示二维码"
      onConfirm={onConfirm}
    />
  );
}

export function AggregateLinkQrButton({
  aggregate,
  request,
  protectedMode,
  objectLabel,
  description,
  testId,
}: AggregateLinkQrButtonProps) {
  const buttonRef = React.useRef<HTMLButtonElement>(null);
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  React.useEffect(() => {
    setConfirmOpen(false);
  }, [aggregate?.id]);
  const qr = useAggregateLinkQr(aggregate, { request, protected: protectedMode });
  const ariaLabel = `显示二维码：${objectLabel}`;
  const requestQr = () => {
    if (!aggregate || qr.disabledReason) return;
    if (protectedMode) setConfirmOpen(true);
    else qr.start();
  };
  const confirmQr = () => {
    setConfirmOpen(false);
    qr.start();
  };
  return (
    <>
      <QrTriggerButton
        buttonRef={buttonRef}
        ariaLabel={ariaLabel}
        disabledReason={qr.disabledReason}
        reasonId={qr.reasonId}
        loading={qr.loading}
        disabled={!aggregate}
        onClick={requestQr}
        testId={testId}
      />
      {protectedMode ? (
        <ProtectedQrConfirm
          open={confirmOpen}
          onOpenChange={setConfirmOpen}
          onConfirm={confirmQr}
        />
      ) : null}
      <QrCodeDialog
        open={qr.open}
        onOpenChange={(open) => {
          if (!open) qr.close();
        }}
        state={qr.state}
        objectLabel={objectLabel}
        description={description}
        protectedMode={protectedMode}
        onRetry={qr.retry}
        returnFocusRef={buttonRef}
      />
    </>
  );
}
