import * as React from 'react';
import type { Aggregate, JsonObject, RuleFormat } from '@/lib/api-types';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { aggregateSecretKey, secretVault } from '@/lib/secret-vault';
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
import { CopyButton, ProtectedCopyButton } from '@/components/common/copy-button';
import { useProtectedCopy } from '@/components/common/use-protected-copy';
import { aggregateUrl, maskTokenUrl, withToken } from './aggregate-model';
import { AggregateContentCacheSection } from './aggregate-content-cache';
import { DEFAULT_LINK_FORMAT_ID, orderLinkFormats } from './link-format';
import { Alert, InlineNote } from './ui-bits';

const RULE_FORMATS = [
  { value: 'mihomo-text', label: 'mihomo text' },
  { value: 'mihomo-yaml', label: 'mihomo YAML' },
  { value: 'sing-box', label: 'sing-box' },
  { value: 'adguard', label: 'AdGuard' },
];

/** 服务端声明有 token → true；明确无 token → false；字段缺失 → undefined（先 refetch 一次）。 */
function declaredToken(aggregate: Aggregate): boolean | undefined {
  const flag = aggregate.stats?.hasAccessToken;
  if (flag === true || secretVault.has(aggregateSecretKey(aggregate.id))) return true;
  if (flag === false) return false;
  return undefined;
}

function formatLink(
  aggregate: Aggregate,
  format: RuleFormat,
  options: Record<string, boolean>,
  token: string | null,
) {
  const base = aggregateUrl(aggregate.publicPath);
  const query: string[] = [];
  if (format.id !== 'mihomo') query.push(`target=${encodeURIComponent(format.id)}`);
  for (const [key, value] of Object.entries(options)) if (value) query.push(`${key}=true`);
  const url = query.length ? `${base}${base.includes('?') ? '&' : '?'}${query.join('&')}` : base;
  return withToken(url, token);
}

function useAggregateCopy(aggregate: Aggregate, buildUrl: (token: string | null) => string) {
  const key = aggregateSecretKey(aggregate.id);
  return useProtectedCopy({
    objectKey: key,
    getToken: () => secretVault.get(key),
    refresh: async () => {
      await api.aggregate(aggregate.id);
    },
    buildUrl,
    hasToken: declaredToken(aggregate),
  });
}

function FormatRow({
  aggregate,
  format,
  options,
}: {
  aggregate: Aggregate;
  format: RuleFormat;
  options: Record<string, boolean>;
}) {
  const copy = useAggregateCopy(aggregate, (token) =>
    formatLink(aggregate, format, options, token),
  );
  const full = formatLink(
    aggregate,
    format,
    options,
    secretVault.get(aggregateSecretKey(aggregate.id)),
  );
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-border-soft bg-surface-sunken px-2.5 py-2">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-body font-medium text-text">{format.label}</span>
          {format.id === DEFAULT_LINK_FORMAT_ID ? (
            <span className="text-meta text-accent">默认</span>
          ) : null}
        </div>
        <div className="break-all font-mono text-meta text-muted">{maskTokenUrl(full)}</div>
        <div className="text-meta text-dim">{format.description}</div>
      </div>
      <ProtectedCopyButton
        copy={copy}
        objectLabel={format.label}
        protectedLabel="复制链接"
        publicLabel="复制链接"
        variant="secondary"
      />
    </div>
  );
}

function FormatRows({
  aggregate,
  formats,
  options,
}: {
  aggregate: Aggregate;
  formats: RuleFormat[];
  options: Record<string, boolean>;
}) {
  return (
    <div className="flex flex-col gap-1">
      {formats.map((format) => (
        <FormatRow key={format.id} aggregate={aggregate} format={format} options={options} />
      ))}
    </div>
  );
}

type SubstoreOptions = {
  includeUnsupportedProxy: boolean;
  prettyYaml: boolean;
  noFlow: boolean;
};

function SubstoreOptionToggles({
  options,
  onChange,
}: {
  options: SubstoreOptions;
  onChange: (next: SubstoreOptions) => void;
}) {
  return (
    <div
      role="group"
      aria-label="格式选项"
      className="flex flex-wrap gap-3 text-meta text-text-soft"
    >
      {(
        [
          ['includeUnsupportedProxy', '含不支持的协议'],
          ['prettyYaml', '更易读的 YAML'],
          ['noFlow', '不查询订阅流量'],
        ] as const
      ).map(([key, label]) => (
        <label key={key} className="flex min-h-10 items-center gap-1.5">
          <input
            type="checkbox"
            className="size-4 accent-[var(--color-accent-fill)]"
            checked={options[key]}
            onChange={(event) => onChange({ ...options, [key]: event.target.checked })}
          />
          {label}
        </label>
      ))}
    </div>
  );
}

function SubstorePreview({ aggregate }: { aggregate: Aggregate }) {
  const [preview, setPreview] = React.useState('');
  const [error, setError] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const runPreview = async () => {
    setBusy(true);
    setError('');
    try {
      const result = await api.previewAggregate({
        kind: aggregate.kind,
        name: aggregate.name,
        slug: aggregate.slug,
        subscriptions: aggregate.subscriptions,
        config: aggregate.config,
      });
      setPreview(String(result.content || '(空)'));
    } catch (err) {
      const message = errorMessage(err);
      setError(message);
      toast.error('预览失败', message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" size="sm" loading={busy} onClick={() => void runPreview()}>
          预览默认输出
        </Button>
        <InlineNote>预览不包含 token；复制含 token 链接需二次确认。</InlineNote>
      </div>
      {error ? (
        <Alert tone="danger" title="预览失败">
          {error}
        </Alert>
      ) : null}
      {preview ? (
        <pre className="max-h-64 overflow-auto rounded-sm border border-border-soft bg-code-bg p-3 font-mono text-meta">
          {preview}
        </pre>
      ) : null}
    </div>
  );
}

function SubstoreFormats({ aggregate, formats }: { aggregate: Aggregate; formats: RuleFormat[] }) {
  const [options, setOptions] = React.useState<SubstoreOptions>({
    includeUnsupportedProxy: false,
    prettyYaml: false,
    noFlow: false,
  });
  const ordered = orderLinkFormats(formats);
  return (
    <div className="flex flex-col gap-3">
      <p className="text-body text-muted">所有格式由订阅引擎原样输出，不注入规则或代理组。</p>
      {aggregate.enabled ? null : (
        <Alert tone="warn" title="聚合停用">
          公开链接暂时不可用，启用后恢复。
        </Alert>
      )}
      {ordered.length === 0 ? (
        <InlineNote>格式列表未加载，请关闭后刷新聚合列表。</InlineNote>
      ) : (
        <>
          <SubstoreOptionToggles options={options} onChange={setOptions} />
          <FormatRows aggregate={aggregate} formats={ordered} options={options} />
          <SubstorePreview aggregate={aggregate} />
          <AggregateContentCacheSection aggregate={aggregate} formats={ordered} />
        </>
      )}
    </div>
  );
}

function RulePreviewControls({
  format,
  onFormatChange,
  strategy,
  onStrategyChange,
}: {
  format: string;
  onFormatChange: (value: string) => void;
  strategy: string;
  onStrategyChange: (value: string) => void;
}) {
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      <label className="flex flex-col gap-1 text-label">
        输出格式
        <NativeSelect value={format} onChange={(event) => onFormatChange(event.target.value)}>
          {RULE_FORMATS.map((item) => (
            <option key={item.value} value={item.value}>
              {item.label}
            </option>
          ))}
        </NativeSelect>
      </label>
      <label htmlFor="aggregate-merge-strategy" className="flex flex-col gap-1 text-label">
        合并策略
        <NativeSelect
          id="aggregate-merge-strategy"
          value={strategy}
          onChange={(event) => onStrategyChange(event.target.value)}
        >
          <option value="merge">合并</option>
          <option value="dedupe">去重</option>
        </NativeSelect>
      </label>
    </div>
  );
}

function RulesPreview({ aggregate }: { aggregate: Aggregate }) {
  const [format, setFormat] = React.useState('mihomo-text');
  const [strategy, setStrategy] = React.useState('merge');
  const [result, setResult] = React.useState<JsonObject | null>(null);
  const [error, setError] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const run = async () => {
    setBusy(true);
    setError('');
    try {
      setResult(await api.ruleFormatPreview({ aggregateId: aggregate.id, format, strategy }));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-3">
      <RulePreviewControls
        format={format}
        onFormatChange={setFormat}
        strategy={strategy}
        onStrategyChange={setStrategy}
      />
      <div>
        <Button variant="secondary" size="sm" loading={busy} onClick={() => void run()}>
          生成预览
        </Button>
      </div>
      {error ? <Alert tone="danger">{error}</Alert> : null}
      {result ? (
        <>
          <pre className="max-h-64 overflow-auto rounded-sm border border-border-soft bg-code-bg p-3 font-mono text-meta">
            {String(result.content || '(空)')}
          </pre>
          <div className="flex items-center justify-between gap-2">
            <span className="text-meta text-muted">
              格式 {String(result.format || format)} · 转换{' '}
              {String((result.stats as JsonObject)?.converted ?? '—')} 条
            </span>
            <CopyButton getValue={() => String(result.content || '')} label="复制内容" />
          </div>
        </>
      ) : null}
    </div>
  );
}

function FixedLink({ aggregate }: { aggregate: Aggregate }) {
  const copy = useAggregateCopy(aggregate, (token) =>
    withToken(aggregateUrl(aggregate.publicPath), token),
  );
  const full = withToken(
    aggregateUrl(aggregate.publicPath),
    secretVault.get(aggregateSecretKey(aggregate.id)),
  );
  return (
    <div className="flex flex-col gap-3">
      <InlineNote>该类型只有固定公开链接，可直接复制或交给客户端使用。</InlineNote>
      <div className="break-all rounded-sm border border-border-soft bg-surface-sunken p-3 font-mono text-body">
        {maskTokenUrl(full)}
      </div>
      <div>
        <ProtectedCopyButton
          copy={copy}
          protectedLabel="复制链接"
          publicLabel="复制链接"
          variant="secondary"
        />
      </div>
    </div>
  );
}

function FooterCopy({ aggregate }: { aggregate: Aggregate }) {
  const copy = useAggregateCopy(aggregate, (token) =>
    withToken(aggregateUrl(aggregate.publicPath), token),
  );
  return (
    <ProtectedCopyButton
      copy={copy}
      protectedLabel="复制受保护链接"
      publicLabel="复制公开地址（不含密钥）"
      variant="primary"
    />
  );
}

export function AggregateLinkDialog({
  open,
  onOpenChange,
  aggregate,
  formats,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  aggregate: Aggregate | null;
  formats: RuleFormat[];
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg" className="max-w-[1080px]" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>{aggregate?.kind === 'rules' ? '规则格式预览' : '订阅链接'}</DialogTitle>
          <DialogDescription>{aggregate?.name}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          {aggregate?.kind === 'substore' ? (
            <SubstoreFormats aggregate={aggregate} formats={formats} />
          ) : aggregate?.kind === 'rules' ? (
            <RulesPreview aggregate={aggregate} />
          ) : aggregate ? (
            <FixedLink aggregate={aggregate} />
          ) : null}
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
          {aggregate ? <FooterCopy aggregate={aggregate} /> : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
