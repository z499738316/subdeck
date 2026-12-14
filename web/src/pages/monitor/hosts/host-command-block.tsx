import { useRef } from 'react';
import { Copy } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/input';

function HostCommandManualPanel({
  title,
  value,
  retrying,
  onRetry,
  onClose,
}: {
  title: string;
  value: string;
  retrying: boolean;
  onRetry: () => void;
  onClose: () => void;
}) {
  const areaRef = useRef<HTMLTextAreaElement>(null);
  return (
    <div className="flex flex-col gap-2 rounded-sm border border-danger/40 bg-danger-soft p-3">
      <p role="alert" className="text-meta text-danger">
        复制失败，请手动复制
      </p>
      <Textarea
        ref={areaRef}
        readOnly
        rows={4}
        value={value}
        data-private
        aria-label={`${title}手动复制内容`}
        onFocus={(event) => event.currentTarget.select()}
        className="font-mono text-code"
      />
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" size="sm" onClick={() => areaRef.current?.select()}>
          全选
        </Button>
        <Button
          variant="secondary"
          size="sm"
          loading={retrying}
          loadingLabel="重试复制"
          onClick={onRetry}
        >
          重试复制
        </Button>
        <Button variant="ghost" size="sm" onClick={onClose}>
          关闭
        </Button>
      </div>
    </div>
  );
}

function HostCommandHeader({
  title,
  copyLabel,
  copying,
  onCopy,
}: {
  title: string;
  copyLabel: string;
  copying: boolean;
  onCopy: () => void;
}) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="text-label font-medium text-text-soft">{title}</span>
      <Button
        variant="secondary"
        size="sm"
        aria-label={copyLabel}
        onClick={onCopy}
        loading={copying}
        loadingLabel="复制"
        className="gap-1.5"
      >
        <Copy aria-hidden className="size-3.5" />
        复制
      </Button>
    </div>
  );
}

export function HostCommandBlock({
  title,
  code,
  codeTestId,
  copyLabel,
  copying,
  error,
  manualValue,
  manualRetrying = false,
  onCopy,
  onRetryManual,
  onCloseManual,
}: {
  title: string;
  code: string;
  codeTestId: string;
  copyLabel: string;
  copying: boolean;
  error: string | null;
  manualValue: string | null;
  manualRetrying?: boolean;
  onCopy: () => void;
  onRetryManual: () => void;
  onCloseManual: () => void;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5" data-testid={`${codeTestId}-block`}>
      <HostCommandHeader title={title} copyLabel={copyLabel} copying={copying} onCopy={onCopy} />
      <pre
        role="region"
        aria-label={`${title}命令`}
        data-testid={codeTestId}
        className="host-command-code m-0 p-3"
      >
        {code}
      </pre>
      {error ? (
        <p role="alert" className="text-meta text-danger">
          {error}
        </p>
      ) : null}
      {manualValue !== null ? (
        <HostCommandManualPanel
          title={title}
          value={manualValue}
          retrying={manualRetrying}
          onRetry={onRetryManual}
          onClose={onCloseManual}
        />
      ) : null}
    </div>
  );
}
