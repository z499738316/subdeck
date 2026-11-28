import * as React from 'react';
import type { JsonObject, RuleFormat } from '@/lib/api-types';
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
import { maskTokenUrl } from './aggregate-model';
import { summaryTitle, type SubscriptionSummary } from './subscription-model';
import { Alert, InlineNote } from './ui-bits';

const OPTIONS = [
  { key: 'includeUnsupportedProxy', label: '包含不支持的协议' },
  { key: 'prettyYaml', label: '更易读的 YAML' },
  { key: 'noFlow', label: '不查询订阅流量' },
] as const;

function LinkOptions({
  target,
  options,
  formats,
  onTarget,
  onOptions,
}: {
  target: string;
  options: Record<string, boolean>;
  formats: RuleFormat[];
  onTarget: (value: string) => void;
  onOptions: (value: Record<string, boolean>) => void;
}) {
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      <label className="flex flex-col gap-1 text-label">
        输出格式
        <NativeSelect value={target} onChange={(event) => onTarget(event.target.value)}>
          {formats.map((format) => (
            <option key={format.id} value={format.id}>
              {format.label}
            </option>
          ))}
        </NativeSelect>
      </label>
      <div className="flex flex-wrap items-center gap-3 text-meta text-text-soft">
        {OPTIONS.map((option) => (
          <label key={option.key} className="flex min-h-8 items-center gap-1.5">
            <input
              type="checkbox"
              className="size-4 accent-[var(--color-accent-fill)]"
              checked={Boolean(options[option.key])}
              onChange={(event) => onOptions({ ...options, [option.key]: event.target.checked })}
            />
            {option.label}
          </label>
        ))}
      </div>
    </div>
  );
}

function LinkResult({ url, result, target }: { url: string; result: JsonObject; target: string }) {
  const protectedLink = result.hasAccessToken === true;
  return (
    <div className="flex flex-col gap-2 rounded-sm border border-border-soft bg-surface-sunken p-3">
      <div className="break-all font-mono text-body text-text-soft">{maskTokenUrl(url)}</div>
      <div className="text-meta text-muted">
        格式 {String((result.format as JsonObject)?.label || target)} ·{' '}
        {protectedLink ? '需要访问密钥' : '无访问密钥'}
        {result.link ? ' · 已有隐藏链接' : ' · 本次新建隐藏链接'}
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

function useSubscriptionLinkDialog(
  open: boolean,
  subscription: SubscriptionSummary | null,
  formats: RuleFormat[],
) {
  const [target, setTarget] = React.useState(formats[0]?.id || 'mihomo');
  const [options, setOptions] = React.useState<Record<string, boolean>>({});
  const [result, setResult] = React.useState<JsonObject | null>(null);
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => {
    if (!open) {
      setResult(null);
      return;
    }
    setTarget(formats[0]?.id || 'mihomo');
    setOptions({});
    setResult(null);
  }, [open, formats]);
  const generate = async () => {
    if (!subscription) return;
    setBusy(true);
    try {
      setResult(
        await api.subscriptionLink(subscription.name, {
          target,
          ...Object.fromEntries(Object.entries(options).filter(([, value]) => value)),
        }),
      );
    } catch (err) {
      toast.error('生成链接失败', errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return { target, setTarget, options, setOptions, result, busy, generate };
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
  const link = useSubscriptionLinkDialog(open, subscription, formats);
  const url = String(link.result?.url || '');
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg" className="max-w-[640px]" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>订阅公开链接</DialogTitle>
          <DialogDescription>
            {subscription ? summaryTitle(subscription) : ''} · 首次生成会懒创建隐藏聚合链接。
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-3">
          {subscription && !subscription.enabled ? (
            <Alert tone="warn">订阅已停用，启用后才能生成公开链接。</Alert>
          ) : null}
          <LinkOptions
            target={link.target}
            options={link.options}
            formats={formats}
            onTarget={link.setTarget}
            onOptions={link.setOptions}
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              loading={link.busy}
              disabled={!subscription?.enabled}
              onClick={() => void link.generate()}
            >
              生成链接
            </Button>
            <InlineNote>链接中的密钥只在复制时写入剪贴板，页面只显示掩码。</InlineNote>
          </div>
          {link.result && url ? (
            <LinkResult url={url} result={link.result} target={link.target} />
          ) : null}
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
