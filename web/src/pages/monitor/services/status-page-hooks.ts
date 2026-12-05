import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { StatusPageState } from '../monitor-types';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import { copyText } from '@/lib/copy';
import { errorMessage } from '@/lib/errors';
import { toast } from '@/lib/toast';

export type ConfirmAction = 'reset' | 'rotate';

export function buildAddress(origin: string, statusPage: StatusPageState | undefined): string {
  if (!statusPage?.path) return '';
  const path = statusPage.path.startsWith('/') ? statusPage.path : `/${statusPage.path}`;
  return `${origin}${path}`;
}

export function withToken(address: string, token: string): string {
  const separator = address.includes('?') ? '&' : '?';
  return `${address}${separator}token=${encodeURIComponent(token)}`;
}

export function useStatusPageSettings(
  statusPage: StatusPageState | undefined,
  setActionError: (message: string | null) => void,
) {
  const queryClient = useQueryClient();
  const [enabled, setEnabled] = useState(false);
  const [tokenRequired, setTokenRequired] = useState(false);
  const [savingField, setSavingField] = useState<'enabled' | 'tokenRequired' | null>(null);

  useEffect(() => {
    if (!statusPage) return;
    setEnabled(statusPage.enabled);
    setTokenRequired(statusPage.tokenRequired);
  }, [statusPage]);

  const applyState = (next: StatusPageState) => {
    queryClient.setQueryData(queryKeys.statusPage, next);
    setEnabled(next.enabled);
    setTokenRequired(next.tokenRequired);
  };

  const toggle = async (field: 'enabled' | 'tokenRequired', value: boolean) => {
    const previous = field === 'enabled' ? enabled : tokenRequired;
    if (field === 'enabled') setEnabled(value);
    else setTokenRequired(value);
    setSavingField(field);
    setActionError(null);
    try {
      const next = (
        await api.updateStatusPage({
          enabled: field === 'enabled' ? value : enabled,
          tokenRequired: field === 'tokenRequired' ? value : tokenRequired,
        })
      ).data;
      applyState(next);
    } catch (error) {
      if (field === 'enabled') setEnabled(previous);
      else setTokenRequired(previous);
      setActionError(errorMessage(error));
    } finally {
      setSavingField(null);
    }
  };

  return { enabled, tokenRequired, savingField, applyState, toggle };
}

export function useStatusPageLinkActions(options: {
  baseAddress: string;
  tokenRequired: boolean;
  open: boolean;
  setActionError: (message: string | null) => void;
}) {
  const { baseAddress, tokenRequired, open, setActionError } = options;
  const [manualUrl, setManualUrl] = useState('');
  const [copying, setCopying] = useState(false);

  useEffect(() => {
    if (!open) setManualUrl('');
  }, [open]);

  const resolveFullAddress = async (): Promise<string> => {
    if (!tokenRequired) return baseAddress;
    const { data } = await api.statusPageToken();
    return withToken(baseAddress, data.token);
  };

  const copyAddress = async () => {
    setCopying(true);
    setActionError(null);
    setManualUrl('');
    try {
      const address = await resolveFullAddress();
      const result = await copyText(address, { sensitive: true });
      if (!result.ok) {
        setManualUrl(address);
        setActionError('复制失败，请手动复制');
        return;
      }
      toast.success('复制成功');
    } catch (error) {
      setActionError(`读取状态页 token 失败：${errorMessage(error)}`);
    } finally {
      setCopying(false);
    }
  };

  const openAddress = async () => {
    setActionError(null);
    try {
      const address = await resolveFullAddress();
      window.open(address, '_blank', 'noopener,noreferrer');
    } catch (error) {
      setActionError(`读取状态页 token 失败：${errorMessage(error)}`);
    }
  };

  return { manualUrl, copying, copyAddress, openAddress };
}

export function useStatusPageDanger(options: {
  open: boolean;
  applyState: (next: StatusPageState) => void;
  setActionError: (message: string | null) => void;
}) {
  const { open, applyState, setActionError } = options;
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(null);
  const [dangerSaving, setDangerSaving] = useState(false);

  useEffect(() => {
    if (!open) setConfirmAction(null);
  }, [open]);

  const runDangerAction = async () => {
    const action = confirmAction;
    if (!action) return;
    setConfirmAction(null);
    setDangerSaving(true);
    setActionError(null);
    try {
      const next = (
        action === 'reset' ? await api.resetStatusPageSlug() : await api.rotateStatusPageToken()
      ).data;
      applyState(next);
      toast.success(action === 'reset' ? '重置完成' : '轮换完成');
    } catch (error) {
      setActionError(errorMessage(error));
    } finally {
      setDangerSaving(false);
    }
  };

  return { confirmAction, setConfirmAction, dangerSaving, runDangerAction };
}

export type StatusPageSettings = ReturnType<typeof useStatusPageSettings>;
export type StatusPageLinkActions = ReturnType<typeof useStatusPageLinkActions>;
export type StatusPageDangerState = ReturnType<typeof useStatusPageDanger>;
