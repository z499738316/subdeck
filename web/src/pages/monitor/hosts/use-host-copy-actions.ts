import { useCallback, useEffect, useRef, useState } from 'react';
import type { MutableRefObject } from 'react';
import type { HostItem } from '../monitor-types';
import { api } from '@/lib/api';
import { copyText } from '@/lib/copy';
import { errorMessage } from '@/lib/errors';
import { toast } from '@/lib/toast';
import { fetchHostInstallCommand, hostBaseUrl, hostIsHttps } from './hosts-command';
import { shortLinkError } from './use-host-quick-access';

/** 一次性短命令成功提示的固定描述（30 分钟/仅成功一次/勿预览/直接执行/重新生成作废）。 */
export const SHORT_COPY_TOAST =
  '30 分钟内有效，仅能成功打开一次；生成后直接到终端执行（兼容 root/sudo），勿在聊天或浏览器预览；重新生成会立即作废旧链接，失败或过期后重新复制。';

export interface HostShortFailure {
  host: HostItem;
  message: string;
}

export interface HostCopyManual {
  host: HostItem;
  value: string;
}

function useCopiedFlash() {
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const flash = useCallback((id: number) => {
    setCopiedId(id);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopiedId(null), 1600);
  }, []);
  return { copiedId, flash };
}

interface ShortRequestArgs {
  host: HostItem;
  busyRef: MutableRefObject<Set<number>>;
  requests: MutableRefObject<Map<number, AbortController>>;
  markBusy: (hostId: number, busy: boolean) => void;
  onGenerated: () => void;
  onError: (failure: HostShortFailure) => void;
  onCopied: (hostId: number) => void;
  onManual: (manual: HostCopyManual) => void;
}

/** 生成短链接并复制接口返回的兼容短命令；失败走 onError，剪贴板拒绝走 onManual（不降级长命令）。 */
async function runShortRequest(args: ShortRequestArgs): Promise<void> {
  const { host, busyRef, requests, markBusy } = args;
  if (busyRef.current.has(host.id) || !hostIsHttps()) return;
  const controller = new AbortController();
  requests.current.get(host.id)?.abort();
  requests.current.set(host.id, controller);
  markBusy(host.id, true);
  try {
    const { data: link } = await api.createHostInstallLink(
      host.id,
      hostBaseUrl(),
      controller.signal,
    );
    if (controller.signal.aborted) return;
    if (!link.compat) {
      args.onError({ host, message: '短命令生成失败：响应缺少命令文本，请稍后重试。' });
      return;
    }
    const result = await copyText(link.compat, { sensitive: true });
    if (controller.signal.aborted) return;
    args.onGenerated();
    if (result.ok) {
      toast.success('复制成功', SHORT_COPY_TOAST);
      args.onCopied(host.id);
      return;
    }
    args.onManual({ host, value: link.compat });
  } catch (error: unknown) {
    if (!controller.signal.aborted) args.onError({ host, message: shortLinkError(error) });
  } finally {
    if (requests.current.get(host.id) === controller) requests.current.delete(host.id);
    markBusy(host.id, false);
  }
}

function useShortManualCopy(flash: (hostId: number) => void) {
  const [shortManual, setShortManual] = useState<HostCopyManual | null>(null);
  const [shortManualRetrying, setShortManualRetrying] = useState(false);
  const seqRef = useRef(0);

  const openManual = useCallback((manual: HostCopyManual) => {
    seqRef.current += 1;
    setShortManual(manual);
  }, []);

  const retryShortManual = useCallback(async () => {
    const manual = shortManual;
    if (!manual) return;
    const seq = seqRef.current;
    setShortManualRetrying(true);
    const result = await copyText(manual.value, { sensitive: true });
    setShortManualRetrying(false);
    if (!result.ok || seqRef.current !== seq) return;
    setShortManual(null);
    toast.success('复制成功', SHORT_COPY_TOAST);
    flash(manual.host.id);
  }, [flash, shortManual]);

  const closeShortManual = useCallback(() => {
    seqRef.current += 1;
    setShortManual(null);
    setShortManualRetrying(false);
  }, []);

  return {
    shortManual,
    shortManualRetrying,
    openManual,
    retryShortManual: () => void retryShortManual(),
    closeShortManual,
  };
}

function useShortCopy(flash: (hostId: number) => void) {
  const [copyingIds, setCopyingIds] = useState<ReadonlySet<number>>(() => new Set());
  const [shortError, setShortError] = useState<HostShortFailure | null>(null);
  const busyRef = useRef(new Set<number>());
  const requests = useRef(new Map<number, AbortController>());
  const manual = useShortManualCopy(flash);
  const openManual = manual.openManual;
  useEffect(
    () => () => {
      for (const controller of requests.current.values()) controller.abort();
    },
    [],
  );
  const markBusy = useCallback((hostId: number, busy: boolean) => {
    if (busy) busyRef.current.add(hostId);
    else busyRef.current.delete(hostId);
    setCopyingIds(new Set(busyRef.current));
  }, []);
  const run = useCallback(
    (host: HostItem) => {
      void runShortRequest({
        host,
        busyRef,
        requests,
        markBusy,
        onGenerated: () => setShortError(null),
        onError: setShortError,
        onCopied: flash,
        onManual: openManual,
      });
    },
    [flash, markBusy, openManual],
  );
  const requestShortCopy = useCallback(
    (host: HostItem) => {
      if (hostIsHttps()) run(host);
    },
    [run],
  );

  const retryShortCopy = useCallback(() => {
    if (shortError) run(shortError.host);
  }, [run, shortError]);

  const dismissShortError = useCallback(() => {
    if (shortError) requests.current.get(shortError.host.id)?.abort();
    setShortError(null);
  }, [shortError]);

  return {
    copyingIds,
    shortError,
    shortRetrying: Boolean(shortError && copyingIds.has(shortError.host.id)),
    requestShortCopy,
    retryShortCopy,
    dismissShortError,
    ...manual,
  };
}

function useFullCopy() {
  const [fullManual, setFullManual] = useState<HostCopyManual | null>(null);
  const [fullCopying, setFullCopying] = useState(false);
  const [confirmHost, setConfirmHost] = useState<HostItem | null>(null);
  const fullBusyRef = useRef(false);

  const run = useCallback(async (host: HostItem) => {
    if (fullBusyRef.current) return;
    fullBusyRef.current = true;
    setFullCopying(true);
    try {
      const command = await fetchHostInstallCommand(host.id);
      const result = await copyText(command.root, { sensitive: true });
      if (result.ok) {
        toast.success('复制成功');
        setFullManual(null);
        return;
      }
      setFullManual({ host, value: command.root });
    } catch (error: unknown) {
      toast.error(errorMessage(error));
    } finally {
      fullBusyRef.current = false;
      setFullCopying(false);
    }
  }, []);

  const requestFullCopy = useCallback(
    (host: HostItem) => {
      if (!hostIsHttps()) {
        setConfirmHost(host);
        return;
      }
      void run(host);
    },
    [run],
  );

  const confirmFullCopy = useCallback(() => {
    const host = confirmHost;
    setConfirmHost(null);
    if (host) void run(host);
  }, [confirmHost, run]);

  return {
    fullManual,
    fullCopying,
    confirmHost,
    requestFullCopy,
    confirmFullCopy,
    cancelConfirm: () => setConfirmHost(null),
    retryFullManual: () => {
      if (fullManual) void run(fullManual.host);
    },
    closeFullManual: () => setFullManual(null),
  };
}

/**
 * 卡片复制动作：默认生成并复制一次性短命令；完整命令只由菜单/失败对话框显式触发。
 * 短链接与完整命令只存在内存和剪贴板；短命令手动面板关闭即清。
 */
export function useHostCopyActions() {
  const { copiedId, flash } = useCopiedFlash();
  const short = useShortCopy(flash);
  const full = useFullCopy();
  const { dismissShortError, shortError } = short;
  const requestFullCopy = full.requestFullCopy;

  const copyFullFromShortError = useCallback(() => {
    const host = shortError?.host;
    dismissShortError();
    if (host) requestFullCopy(host);
  }, [dismissShortError, requestFullCopy, shortError]);

  return {
    copyingIds: short.copyingIds,
    copiedId,
    shortError,
    shortRetrying: short.shortRetrying,
    shortManual: short.shortManual,
    shortManualRetrying: short.shortManualRetrying,
    fullManual: full.fullManual,
    fullCopying: full.fullCopying,
    confirmHost: full.confirmHost,
    requestShortCopy: short.requestShortCopy,
    retryShortCopy: short.retryShortCopy,
    dismissShortError,
    copyFullFromShortError,
    requestFullCopy,
    confirmFullCopy: full.confirmFullCopy,
    cancelConfirm: full.cancelConfirm,
    retryShortManual: short.retryShortManual,
    closeShortManual: short.closeShortManual,
    retryFullManual: full.retryFullManual,
    closeFullManual: full.closeFullManual,
  };
}
