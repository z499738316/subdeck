import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';
import { Copy, Eye, EyeOff } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { HostItem } from '@/lib/api-types';
import { formatHostDateTime } from './hosts-model';

const TOKEN_READ_ERROR =
  '无法读取 token：secret.key 缺失或不匹配。恢复备份后重试，或轮换 token 并重新安装采集器。';

function TokenMeta({
  host,
  visible,
  loading,
  copying,
  onView,
  onCopy,
}: {
  host: HostItem;
  visible: boolean;
  loading: boolean;
  copying: boolean;
  onView: () => void;
  onCopy: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2 text-meta">
      <span className="text-muted">上报 token</span>
      <span data-testid="host-token-masked" className="font-mono text-text">
        {host.tokenHint}
      </span>
      <Button
        variant="ghost"
        size="sm"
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
      <Button
        variant="ghost"
        size="sm"
        aria-label="复制 token"
        onClick={onCopy}
        loading={copying}
        loadingLabel="复制 token"
        className="gap-1.5"
      >
        <Copy aria-hidden className="size-3.5" />
        复制 token
      </Button>
      <span className="ml-auto text-hint text-dim">
        <span data-testid="host-last-rotated">
          上次轮换 {host.lastRotatedAt ? formatHostDateTime(host.lastRotatedAt) : '从未轮换'}
        </span>
        {' · '}
        <span data-testid="host-token-agent-version">采集器 {host.agentVersion || '未上报'}</span>
      </span>
    </div>
  );
}

function TokenValue({
  token,
  copyFailed,
  inputRef,
}: {
  token: string | null;
  copyFailed: boolean;
  inputRef: RefObject<HTMLInputElement | null>;
}) {
  if (!token) return null;
  return (
    <>
      <Input
        ref={inputRef}
        readOnly
        value={token}
        data-private
        aria-label="完整上报 token"
        data-testid="host-token-value"
        onFocus={(event) => event.currentTarget.select()}
        className="font-mono text-code"
      />
      {copyFailed ? (
        <p role="alert" className="text-meta text-danger">
          复制失败，请手动复制
        </p>
      ) : null}
    </>
  );
}

/** 上报 token 面板：默认脱敏；查看/复制按需读取完整 token；关闭即清除。 */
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
  onRetry: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!visible || !token) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [visible, token]);

  return (
    <div className="flex flex-col gap-2 rounded-md border border-border-soft bg-surface-sunken p-3">
      <TokenMeta
        host={host}
        visible={visible}
        loading={loading}
        copying={copying}
        onView={onView}
        onCopy={onCopy}
      />
      {visible ? <TokenValue token={token} copyFailed={copyFailed} inputRef={inputRef} /> : null}
      {error ? (
        <div className="flex flex-wrap items-center gap-2">
          <p role="alert" className="text-meta text-danger">
            {TOKEN_READ_ERROR}
          </p>
          <Button variant="secondary" size="sm" onClick={onRetry}>
            重试
          </Button>
        </div>
      ) : null}
    </div>
  );
}
