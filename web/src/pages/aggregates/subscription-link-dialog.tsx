import * as React from 'react';
import type { RuleFormat } from '@/pages/aggregates/aggregate-types';
import type { SubscriptionLinkResponse } from '@/lib/contracts/generated';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { toast } from '@/lib/toast';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/input';
import { CopyButton } from '@/components/common/copy-button';
import { DEFAULT_LINK_FORMAT_ID } from './link-format';
import { summaryTitle, type SubscriptionSummary } from './subscription-model';
import { Alert, InlineNote } from './ui-bits';

const OPTIONS = [
  { key: 'includeUnsupportedProxy', label: '含不支持的协议' },
  { key: 'prettyYaml', label: '更易读的 YAML' },
  { key: 'noFlow', label: '不查询订阅流量' },
] as const;

const FORMAT_DESC_ID = 'subscription-link-format-desc';

/** 展示用掩码：完整 URL 只在生成结果与剪贴板中出现。 */
function maskTokenUrl(url: string): string {
  return url.replace(/([?&]token=)[^&]*/i, '$1****');
}

function LinkOptions({
  target,
  options,
  formats,
  disabled,
  onTarget,
  onOptions,
}: {
  target: string;
  options: Record<string, boolean>;
  formats: RuleFormat[];
  disabled: boolean;
  onTarget: (value: string) => void;
  onOptions: (value: Record<string, boolean>) => void;
}) {
  const current = formats.find((format) => format.id === target);
  return (
    <div className="grid gap-3 md:grid-cols-2">
      <div className="flex flex-col gap-1">
        <label className="flex flex-col gap-1 text-label">
          输出格式
          <NativeSelect
            value={target}
            disabled={disabled}
            aria-describedby={FORMAT_DESC_ID}
            onChange={(event) => onTarget(event.target.value)}
          >
            {formats.map((format) => (
              <option key={format.id} value={format.id}>
                {format.label}
              </option>
            ))}
          </NativeSelect>
        </label>
        <p id={FORMAT_DESC_ID} className="text-meta text-muted">
          {current?.description}
        </p>
      </div>
      <div
        role="group"
        aria-label="格式选项"
        className="flex flex-wrap items-center gap-3 text-meta text-text-soft"
      >
        {OPTIONS.map((option) => (
          <label key={option.key} className="flex min-h-10 items-center gap-1.5">
            <input
              type="checkbox"
              className="size-4 accent-[var(--color-accent-fill)]"
              checked={Boolean(options[option.key])}
              disabled={disabled}
              onChange={(event) => onOptions({ ...options, [option.key]: event.target.checked })}
            />
            {option.label}
          </label>
        ))}
      </div>
    </div>
  );
}

function LinkResult({ result }: { result: SubscriptionLinkResponse['data'] }) {
  const protectedLink = result.hasAccessToken === true;
  const url = result.url;
  return (
    <div
      aria-live="polite"
      className="flex flex-col gap-2 rounded-sm border border-border-soft bg-surface-sunken p-3"
    >
      <div className="break-all font-mono text-body text-text-soft">{maskTokenUrl(url)}</div>
      <div className="text-meta text-muted">
        格式 {result.format.label} · {protectedLink ? '需要访问密钥' : '无访问密钥'}
      </div>
      <div>
        <CopyButton
          value={url}
          protectedLink={protectedLink}
          label="复制订阅链接"
          variant="primary"
        />
      </div>
    </div>
  );
}

type LinkDialogState = ReturnType<typeof useSubscriptionLinkDialog>;

function useSubscriptionLinkDialog(open: boolean, subscription: SubscriptionSummary | null) {
  const [target, setTargetValue] = React.useState(DEFAULT_LINK_FORMAT_ID);
  const [options, setOptionsValue] = React.useState<Record<string, boolean>>({});
  const [result, setResult] = React.useState<SubscriptionLinkResponse['data'] | null>(null);
  const [error, setError] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  // 只在打开/关闭时重置一次；formats 后台 refetch 不覆盖用户当前选择。
  React.useEffect(() => {
    setTargetValue(DEFAULT_LINK_FORMAT_ID);
    setOptionsValue({});
    setResult(null);
    setError('');
  }, [open]);
  const resetResult = () => {
    setResult(null);
    setError('');
  };
  const setTarget = (value: string) => {
    setTargetValue(value);
    resetResult();
  };
  const setOptions = (value: Record<string, boolean>) => {
    setOptionsValue(value);
    resetResult();
  };
  const generate = async () => {
    if (!subscription) return;
    resetResult();
    setBusy(true);
    try {
      const response = await api.subscriptionLink(subscription.id, {
        target,
        ...Object.fromEntries(Object.entries(options).filter(([, value]) => value)),
      });
      setResult(response.data);
    } catch (err) {
      const message = errorMessage(err);
      setError(message);
      toast.error('生成链接失败', message);
    } finally {
      setBusy(false);
    }
  };
  return { target, setTarget, options, setOptions, result, error, busy, generate };
}

function SubscriptionLinkBody({
  subscription,
  link,
  formats,
}: {
  subscription: SubscriptionSummary | null;
  link: LinkDialogState;
  formats: RuleFormat[];
}) {
  const empty = formats.length === 0;
  const url = link.result?.url || '';
  return (
    <DialogBody className="flex flex-col gap-3">
      {subscription && !subscription.enabled ? (
        <Alert tone="warn" title="订阅停用">
          启用后才能生成公开链接。
        </Alert>
      ) : null}
      {empty ? <InlineNote>格式列表未加载，请关闭后刷新聚合列表。</InlineNote> : null}
      <LinkOptions
        target={link.target}
        options={link.options}
        formats={formats}
        disabled={link.busy || empty}
        onTarget={link.setTarget}
        onOptions={link.setOptions}
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="secondary"
          loading={link.busy}
          aria-busy={link.busy}
          disabled={!subscription?.enabled || empty}
          onClick={() => void link.generate()}
        >
          生成链接
        </Button>
        <InlineNote>完整链接只进剪贴板，页面仅显示掩码。</InlineNote>
      </div>
      {link.error ? (
        <Alert tone="danger" title="生成失败">
          {link.error}
        </Alert>
      ) : null}
      {link.result && url ? <LinkResult result={link.result} /> : null}
    </DialogBody>
  );
}

export function SubscriptionLinkDialog({
  open,
  onOpenChange,
  subscription,
  formats,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  subscription: SubscriptionSummary | null;
  formats: RuleFormat[];
}) {
  const link = useSubscriptionLinkDialog(open, subscription);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg" className="max-w-[640px]" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>订阅公开链接</DialogTitle>
          <DialogDescription>
            {subscription ? summaryTitle(subscription) : ''} · 首次生成会创建隐藏链接。
          </DialogDescription>
        </DialogHeader>
        <SubscriptionLinkBody subscription={subscription} link={link} formats={formats} />
        <DialogFooter>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
