import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';
import { Copy, Eye, EyeOff, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { HostItem } from '../monitor-types';
import { formatHostDateTime } from './hosts-model';

const TOKEN_READ_ERROR =
  '无法读取 token：secret.key 缺失或不匹配。恢复备份后重试，或轮换 token 并重新安装采集器。';

function selectContents(node: HTMLElement | null): void {
  if (!node) return;
  const selection = window.getSelection();
  if (!selection) return;
  const range = document.createRange();
  range.selectNodeContents(node);
  selection.removeAllRanges();
  selection.addRange(range);
}

function TokenViewButton({
  visible,
  loading,
  onView,
}: {
  visible: boolean;
  loading: boolean;
  onView: () => void;
}) {
  return (
    <Button
      variant="ghost"
      size="sm"
      data-testid="host-token-view"
      aria-label={visible ? '隐藏 token' : '查看 token'}
      onClick={onView}
      loading={loading && !visible}
      loadingLabel="读取 token"
      className="gap-1.5"
    >
      {visible ? (
        <EyeOff aria-hidden className="size-3.5" />
      ) : (
        <Eye aria-hidden className="size-3.5" />
      )}
      {visible ? '隐藏 token' : '查看 token'}
    </Button>
  );
}

function TokenCopyButton({ copying, onCopy }: { copying: boolean; onCopy: () => void }) {
  return (
    <Button
      variant="ghost"
      size="sm"
      data-testid="host-token-copy"
      aria-label="复制 token"
      onClick={onCopy}
      loading={copying}
      loadingLabel="复制 token"
      className="gap-1.5"
    >
      <Copy aria-hidden className="size-3.5" />
      复制 token
    </Button>
  );
}

function TokenRotateButton({ onRotate }: { onRotate: () => void }) {
  return (
    <Button
      variant="secondary"
      size="sm"
      data-testid="host-token-rotate"
      aria-label="轮换 token"
      onClick={onRotate}
      className="ml-auto gap-1.5"
    >
      <RefreshCw aria-hidden className="size-3.5" />
      轮换
    </Button>
  );
}

function TokenRow({
  host,
  visible,
  loading,
  copying,
  onView,
  onCopy,
  onRotate,
}: {
  host: HostItem;
  visible: boolean;
  loading: boolean;
  copying: boolean;
  onView: () => void;
  onCopy: () => void;
  onRotate: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2 text-meta">
      <span className="text-muted">上报 token</span>
      <span data-testid="host-token-masked" className="font-mono text-text">
        {host.tokenHint}
      </span>
      <TokenViewButton visible={visible} loading={loading} onView={onView} />
      <TokenCopyButton copying={copying} onCopy={onCopy} />
      <TokenRotateButton onRotate={onRotate} />
    </div>
  );
}

function TokenValue({
  token,
  copyFailed,
  valueRef,
}: {
  token: string | null;
  copyFailed: boolean;
  valueRef: RefObject<HTMLButtonElement | null>;
}) {
  if (!token) return null;
  return (
    <>
      <button
        ref={valueRef}
        type="button"
        role="textbox"
        tabIndex={0}
        aria-readonly="true"
        aria-label="完整上报 token"
        data-private
        data-testid="host-token-value"
        title="点击全选"
        onFocus={(event) => selectContents(event.currentTarget)}
        onClick={(event) => selectContents(event.currentTarget)}
        className="block w-full cursor-text break-all rounded-xs border border-border-soft bg-code-bg p-3 text-left font-mono text-code text-text select-all"
      >
        {token}
      </button>
      {copyFailed ? (
        <p role="alert" className="text-meta text-danger">
          复制失败，请手动复制
        </p>
      ) : null}
    </>
  );
}

function TokenReadError({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <p role="alert" className="text-meta text-danger">
        {TOKEN_READ_ERROR}
      </p>
      <Button variant="secondary" size="sm" onClick={onRetry}>
        重试
      </Button>
    </div>
  );
}

function TokenMeta({ host }: { host: HostItem }) {
  return (
    <p className="text-hint text-dim">
      <span data-testid="host-last-rotated">
        上次轮换 {host.lastRotatedAt ? formatHostDateTime(host.lastRotatedAt) : '从未轮换'}
      </span>
      {' · '}
      <span data-testid="host-token-agent-version">采集器 {host.agentVersion || '未上报'}</span>
    </p>
  );
}

function useTokenValueFocus(
  visible: boolean,
  token: string | null,
  valueRef: RefObject<HTMLButtonElement | null>,
): void {
  useEffect(() => {
    if (!visible || !token) return;
    valueRef.current?.focus();
    selectContents(valueRef.current);
  }, [visible, token, valueRef]);
}

/** 上报 token 面板：只读文本 + 查看/复制/轮换；关闭即清除。 */
export function HostTokenPanel({
  host,
  token,
  visible,
  loading,
  copying,
  copyFailed,
  error,
  onView,
  onCopy,
  onRotate,
  onRetry,
}: {
  host: HostItem;
  token: string | null;
  visible: boolean;
  loading: boolean;
  copying: boolean;
  copyFailed: boolean;
  error: boolean;
  onView: () => void;
  onCopy: () => void;
  onRotate: () => void;
  onRetry: () => void;
}) {
  const valueRef = useRef<HTMLButtonElement>(null);
  useTokenValueFocus(visible, token, valueRef);
  return (
    <div
      data-testid="host-token-panel"
      className="flex flex-col gap-2 rounded-md border border-border-soft bg-surface-sunken p-3"
    >
      <TokenRow
        host={host}
        visible={visible}
        loading={loading}
        copying={copying}
        onView={onView}
        onCopy={onCopy}
        onRotate={onRotate}
      />
      {visible ? <TokenValue token={token} copyFailed={copyFailed} valueRef={valueRef} /> : null}
      {error ? <TokenReadError onRetry={onRetry} /> : null}
      <TokenMeta host={host} />
    </div>
  );
}
