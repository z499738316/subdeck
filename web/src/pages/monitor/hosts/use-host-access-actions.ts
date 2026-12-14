import { useCallback, useEffect, useState } from 'react';
import type { HostItem } from '../monitor-types';
import { errorMessage } from '@/lib/errors';
import { api } from '@/lib/api';
import { copyText } from '@/lib/copy';
import { toast } from '@/lib/toast';
import {
  fetchHostInstallCommand,
  hostCommandPreview,
  hostIsHttps,
  maskHostCommands,
  type MaskedHostCommands,
} from './hosts-command';
import { useHostQuickAccess, type HostQuickActions } from './use-host-quick-access';

export type HostCommandKind = 'root' | 'sudo' | 'uninstall';

export interface HostCommandManual {
  kind: HostCommandKind;
  value: string;
}

export interface HostCommandError {
  kind: HostCommandKind;
  message: string;
}

type HttpsGuard = (label: string, run: () => void) => void;

export interface HostCommandActions {
  commands: MaskedHostCommands;
  busy: HostCommandKind | null;
  error: HostCommandError | null;
  manual: HostCommandManual | null;
  requestCopy: (kind: HostCommandKind) => void;
  retryManual: () => void;
  closeManual: () => void;
  reset: () => void;
}

const COMMAND_LABEL: Record<HostCommandKind, string> = {
  root: '复制安装命令',
  sudo: '复制安装命令',
  uninstall: '复制卸载命令',
};

interface CommandCopyResult {
  ok: boolean;
  commands: MaskedHostCommands;
  value: string;
}

async function loadAndCopyCommand(
  host: HostItem,
  kind: HostCommandKind,
): Promise<CommandCopyResult> {
  const full = await fetchHostInstallCommand(host.id);
  const commands = maskHostCommands(full, host.tokenHint);
  const result = await copyText(full[kind], { sensitive: true });
  return { ok: result.ok, commands, value: full[kind] };
}

interface CommandCopyRunner {
  busy: HostCommandKind | null;
  error: HostCommandError | null;
  manual: HostCommandManual | null;
  requestCopy: (kind: HostCommandKind) => void;
  retryManual: () => void;
  closeManual: () => void;
  resetCopy: () => void;
}

function useCommandRunner(
  host: HostItem,
  setCommands: (commands: MaskedHostCommands) => void,
  setBusy: (kind: HostCommandKind | null) => void,
  setError: (error: HostCommandError | null) => void,
  setManual: (manual: HostCommandManual | null) => void,
) {
  return useCallback(
    async (kind: HostCommandKind) => {
      setBusy(kind);
      setError(null);
      try {
        const result = await loadAndCopyCommand(host, kind);
        setCommands(result.commands);
        if (result.ok) {
          toast.success('复制成功');
          setManual(null);
        } else {
          setManual({ kind, value: result.value });
        }
      } catch (err: unknown) {
        setError({ kind, message: `无法读取安装命令：${errorMessage(err)}` });
      } finally {
        setBusy(null);
      }
    },
    [host, setBusy, setCommands, setError, setManual],
  );
}

function useHostCommandCopy(
  host: HostItem,
  ensureHttps: HttpsGuard,
  setCommands: (commands: MaskedHostCommands) => void,
): CommandCopyRunner {
  const [busy, setBusy] = useState<HostCommandKind | null>(null);
  const [error, setError] = useState<HostCommandError | null>(null);
  const [manual, setManual] = useState<HostCommandManual | null>(null);
  const runCopy = useCommandRunner(host, setCommands, setBusy, setError, setManual);

  const requestCopy = useCallback(
    (kind: HostCommandKind) => {
      setManual(null);
      setError(null);
      if (kind !== 'uninstall' && !hostIsHttps()) {
        ensureHttps(COMMAND_LABEL[kind], () => void runCopy(kind));
        return;
      }
      void runCopy(kind);
    },
    [ensureHttps, runCopy, setError, setManual],
  );

  const retryManual = useCallback(() => {
    if (manual) void runCopy(manual.kind);
  }, [manual, runCopy]);

  const resetCopy = useCallback(() => {
    setBusy(null);
    setError(null);
    setManual(null);
  }, [setBusy, setError, setManual]);

  return {
    busy,
    error,
    manual,
    requestCopy,
    retryManual,
    closeManual: () => setManual(null),
    resetCopy,
  };
}

export function useHostCommandActions(host: HostItem, ensureHttps: HttpsGuard): HostCommandActions {
  const [commands, setCommands] = useState<MaskedHostCommands>(() =>
    hostCommandPreview(host.tokenHint),
  );
  const copy = useHostCommandCopy(host, ensureHttps, setCommands);
  const resetCopy = copy.resetCopy;

  useEffect(() => {
    setCommands(hostCommandPreview(host.tokenHint));
    resetCopy();
  }, [host.id, host.tokenHint, resetCopy]);

  const reset = useCallback(() => {
    setCommands(hostCommandPreview(host.tokenHint));
    resetCopy();
  }, [host.tokenHint, resetCopy]);

  return {
    commands,
    busy: copy.busy,
    error: copy.error,
    manual: copy.manual,
    requestCopy: copy.requestCopy,
    retryManual: copy.retryManual,
    closeManual: copy.closeManual,
    reset,
  };
}

export interface HostTokenActions {
  token: string | null;
  visible: boolean;
  loading: boolean;
  copying: boolean;
  copyFailed: boolean;
  error: boolean;
  view: () => void;
  copy: () => void;
  retry: () => void;
  reset: () => void;
}

interface HostTokenValue {
  token: string | null;
  loading: boolean;
  error: boolean;
  reset: () => void;
  load: () => Promise<string | null>;
}

function useHostTokenValue(host: HostItem): HostTokenValue {
  const [token, setToken] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);

  const reset = useCallback(() => {
    setToken(null);
    setLoading(false);
    setError(false);
  }, []);
  useEffect(() => reset(), [host.id, reset]);

  const load = useCallback(async (): Promise<string | null> => {
    setLoading(true);
    setError(false);
    try {
      const result = await api.hostToken(host.id);
      setToken(result.data.token);
      return result.data.token;
    } catch {
      setError(true);
      return null;
    } finally {
      setLoading(false);
    }
  }, [host.id]);

  return { token, loading, error, reset, load };
}

interface TokenCopyOptions {
  token: string | null;
  load: () => Promise<string | null>;
  ensureHttps: HttpsGuard;
  onManual: () => void;
}

function useHostTokenCopy({ token, load, ensureHttps, onManual }: TokenCopyOptions) {
  const [copying, setCopying] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);

  const reset = useCallback(() => {
    setCopying(false);
    setCopyFailed(false);
  }, []);

  const runCopy = useCallback(async () => {
    setCopying(true);
    setCopyFailed(false);
    const valueToCopy = token ?? (await load());
    if (!valueToCopy) {
      setCopying(false);
      return;
    }
    const result = await copyText(valueToCopy, { sensitive: true });
    setCopying(false);
    if (result.ok) {
      toast.success('复制成功');
      return;
    }
    setCopyFailed(true);
    onManual();
  }, [load, onManual, token]);

  const copy = useCallback(() => {
    if (!hostIsHttps()) {
      ensureHttps('复制 token', () => void runCopy());
      return;
    }
    void runCopy();
  }, [ensureHttps, runCopy]);

  return { copying, copyFailed, copy, reset };
}

export function useHostTokenActions(host: HostItem, ensureHttps: HttpsGuard): HostTokenActions {
  const value = useHostTokenValue(host);
  const [visible, setVisible] = useState(false);
  const { token, load, reset: resetValue } = value;
  const copyState = useHostTokenCopy({
    token,
    load,
    ensureHttps,
    onManual: () => setVisible(true),
  });
  const resetCopyState = copyState.reset;

  const reset = useCallback(() => {
    resetValue();
    setVisible(false);
    resetCopyState();
  }, [resetCopyState, resetValue]);
  useEffect(() => reset(), [host.id, reset]);

  const view = useCallback(() => {
    if (visible) {
      setVisible(false);
      resetValue();
      return;
    }
    void load().then((loaded) => {
      if (loaded) setVisible(true);
    });
  }, [load, resetValue, visible]);

  return {
    token,
    visible,
    loading: value.loading,
    copying: copyState.copying,
    copyFailed: copyState.copyFailed,
    error: value.error,
    view,
    copy: copyState.copy,
    retry: () =>
      void load().then((loaded) => {
        if (loaded) setVisible(true);
      }),
    reset,
  };
}

export interface HostAccessController {
  confirm: { label: string; run: () => void } | null;
  tokenActions: HostTokenActions;
  commandActions: HostCommandActions;
  quickActions: HostQuickActions;
  ensureHttps: HttpsGuard;
  setConfirmOpen: (open: boolean) => void;
  confirmCopy: () => void;
  close: () => void;
}

/** 接入信息控制器：HTTP 二次确认 + token/命令按需读取 + 新接入方式 + 关闭清空。 */
export function useHostAccessController(host: HostItem, onClose: () => void): HostAccessController {
  const [confirm, setConfirm] = useState<{ label: string; run: () => void } | null>(null);
  const ensureHttps = useCallback((label: string, run: () => void) => {
    setConfirm({ label, run });
  }, []);
  const tokenActions = useHostTokenActions(host, ensureHttps);
  const commandActions = useHostCommandActions(host, ensureHttps);
  const quickActions = useHostQuickAccess(host);
  const resetToken = tokenActions.reset;
  const resetQuick = quickActions.reset;

  // 轮换成功（tokenHint/lastRotatedAt 变化）后清掉旧 token 与已展示的短命令/下载状态。
  useEffect(() => {
    resetToken();
    resetQuick();
  }, [host.tokenHint, host.lastRotatedAt, resetToken, resetQuick]);

  const close = useCallback(() => {
    tokenActions.reset();
    commandActions.reset();
    quickActions.reset();
    setConfirm(null);
    onClose();
  }, [commandActions, onClose, quickActions, tokenActions]);

  const confirmCopy = useCallback(() => {
    const action = confirm;
    setConfirm(null);
    action?.run();
  }, [confirm]);

  return {
    confirm,
    tokenActions,
    commandActions,
    quickActions,
    ensureHttps,
    setConfirmOpen: (open: boolean) => {
      if (!open) setConfirm(null);
    },
    confirmCopy,
    close,
  };
}
