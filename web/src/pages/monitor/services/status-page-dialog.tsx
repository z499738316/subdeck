import { useEffect, useRef, useState } from 'react';
import {
  buildAddress,
  useStatusPageDanger,
  useStatusPageLinkActions,
  useStatusPageSettings,
} from './status-page-hooks';
import { StatusPageDangerConfirm } from './status-page-danger-confirm';
import { StatusPageDialogContent } from './status-page-sections';
import { useStatusPage } from './use-monitor-data';

/** 状态页设置（02-ui §6.14）：开关即时保存、地址遮罩、复制/打开/重置/轮换。 */
export function StatusPageDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const statusQuery = useStatusPage(open);
  const statusPage = statusQuery.data;
  const origin = typeof window === 'undefined' ? '' : window.location.origin;
  const [actionError, setActionError] = useState<string | null>(null);
  const manualRef = useRef<HTMLTextAreaElement>(null);
  const settings = useStatusPageSettings(statusPage, setActionError);
  const baseAddress = buildAddress(origin, statusPage);
  const maskedAddress = settings.enabled
    ? settings.tokenRequired
      ? `${baseAddress}?token=••••••••`
      : baseAddress
    : '';
  const link = useStatusPageLinkActions({
    baseAddress,
    tokenRequired: settings.tokenRequired,
    open,
    setActionError,
  });
  const danger = useStatusPageDanger({ open, applyState: settings.applyState, setActionError });

  useEffect(() => {
    if (!open) setActionError(null);
  }, [open]);

  useEffect(() => {
    if (link.manualUrl) manualRef.current?.focus();
  }, [link.manualUrl]);

  return (
    <>
      <StatusPageDialogContent
        open={open}
        onClose={onClose}
        actionError={actionError}
        maskedAddress={maskedAddress}
        hasStatusPage={Boolean(statusPage)}
        manualRef={manualRef}
        settings={settings}
        link={link}
        danger={danger}
        load={{
          isPending: statusQuery.isPending,
          isError: statusQuery.isError,
          error: statusQuery.error,
          onRetry: () => void statusQuery.refetch(),
        }}
      />
      <StatusPageDangerConfirm
        confirmAction={danger.confirmAction}
        onOpenChange={danger.setConfirmAction}
        onConfirm={danger.runDangerAction}
      />
    </>
  );
}
