import { useCallback, useEffect, useRef, useState } from 'react';
import type { HostFileDownload, HostInstallLink, HostItem } from '../monitor-types';
import { api } from '@/lib/api';
import { ApiError } from '@/lib/errors';
import { toast } from '@/lib/toast';
import { hostBaseUrl } from './hosts-command';

export type HostShortState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; link: HostInstallLink }
  | { status: 'expired'; link: HostInstallLink }
  | { status: 'error'; message: string };

export type HostDownloadState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'done'; filename: string }
  | { status: 'error'; message: string };

export type HostDownloadKind = 'script' | 'bundle';

export interface HostQuickActions {
  short: HostShortState;
  script: HostDownloadState;
  bundle: HostDownloadState;
  generateShortLink: () => void;
  downloadScript: () => void;
  downloadBundle: () => void;
  reset: () => void;
}

/** 429 的等待秒数只来自 Retry-After（缺失时不编造秒数）。 */
function rateSuffix(error: ApiError): string {
  return error.retryAfterSeconds > 0 ? `，请 ${error.retryAfterSeconds} 秒后重试` : '';
}

function reasonFor(error: unknown, kind: 'short' | 'download'): string {
  if (error instanceof ApiError) {
    if (error.status === 0) return '网络连接失败，请检查服务后重试。';
    if (error.status === 401) return '登录状态失效，请重新登录。';
    if (error.status === 404 && kind === 'download') return '主机不存在，请刷新列表后重试。';
    if (error.status === 429) return `请求过于频繁${rateSuffix(error)}。`;
    if (error.status === 503) return '服务端密钥不可用，请联系管理员恢复备份后重试。';
    return `请求失败（${error.status}），请稍后重试。`;
  }
  return '网络连接失败，请检查服务后重试。';
}

export function shortLinkError(error: unknown): string {
  return `短命令生成失败：${reasonFor(error, 'short')}`;
}

export function downloadError(error: unknown): string {
  return `下载失败：${reasonFor(error, 'download')}`;
}

function saveDownload({ blob, filename }: HostFileDownload): void {
  if (typeof URL.createObjectURL !== 'function') return;
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

function useShortExpiry(state: HostShortState, setState: (next: HostShortState) => void): void {
  useEffect(() => {
    if (state.status !== 'ready') return undefined;
    const delay = Date.parse(state.link.expiresAt) - Date.now();
    if (Number.isNaN(delay)) return undefined;
    if (delay <= 0) {
      setState({ status: 'expired', link: state.link });
      return undefined;
    }
    const timer = window.setTimeout(() => setState({ status: 'expired', link: state.link }), delay);
    return () => window.clearTimeout(timer);
  }, [state, setState]);
}

function useShortLink(hostId: number) {
  const [state, setState] = useState<HostShortState>({ status: 'idle' });
  const abortRef = useRef<AbortController | null>(null);
  const reset = useCallback(() => {
    abortRef.current?.abort();
    setState({ status: 'idle' });
  }, []);
  useEffect(() => reset(), [hostId, reset]);
  useShortExpiry(state, setState);

  const generate = useCallback(() => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setState({ status: 'loading' });
    api
      .createHostInstallLink(hostId, hostBaseUrl())
      .then(({ data: link }) => {
        if (!controller.signal.aborted) setState({ status: 'ready', link });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted)
          setState({ status: 'error', message: shortLinkError(error) });
      });
  }, [hostId]);

  return { state, generate, reset };
}

function fetchDownload(hostId: number, kind: HostDownloadKind, signal: AbortSignal) {
  return kind === 'script'
    ? api.downloadHostInstallScript(hostId, hostBaseUrl(), signal)
    : api.downloadHostOfflinePackage(hostId, hostBaseUrl(), signal);
}

function useFileDownload(hostId: number, kind: HostDownloadKind) {
  const [state, setState] = useState<HostDownloadState>({ status: 'idle' });
  const abortRef = useRef<AbortController | null>(null);
  const reset = useCallback(() => {
    abortRef.current?.abort();
    setState({ status: 'idle' });
  }, []);
  useEffect(() => reset(), [hostId, reset]);

  const start = useCallback(() => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setState({ status: 'loading' });
    fetchDownload(hostId, kind, controller.signal)
      .then((file) => {
        if (controller.signal.aborted) return;
        saveDownload(file);
        setState({ status: 'done', filename: file.filename });
        toast.success('下载完成');
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted)
          setState({ status: 'error', message: downloadError(error) });
      });
  }, [hostId, kind]);

  return { state, start, reset };
}

export function useHostQuickAccess(host: HostItem): HostQuickActions {
  const short = useShortLink(host.id);
  const script = useFileDownload(host.id, 'script');
  const bundle = useFileDownload(host.id, 'bundle');
  const resetShort = short.reset;
  const resetScript = script.reset;
  const resetBundle = bundle.reset;

  const reset = useCallback(() => {
    resetShort();
    resetScript();
    resetBundle();
  }, [resetBundle, resetScript, resetShort]);

  return {
    short: short.state,
    script: script.state,
    bundle: bundle.state,
    generateShortLink: short.generate,
    downloadScript: script.start,
    downloadBundle: bundle.start,
    reset,
  };
}
