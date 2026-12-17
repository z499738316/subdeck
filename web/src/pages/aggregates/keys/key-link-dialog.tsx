/*
 * 订阅聚合密钥链接弹窗：选择输出格式与格式选项后，复制该密钥专属的受保护链接。
 * 链接包含访问密钥且写审计；完整 URL 只进剪贴板、不渲染到页面。
 */
import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import type { Aggregate, RuleFormat } from '@/pages/aggregates/aggregate-types';
import type { AggregateLinkRequest } from '@/lib/contracts/generated';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { queryKeys } from '@/lib/query-keys';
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
import { DEFAULT_LINK_FORMAT_ID, orderLinkFormats } from '../link-format';
import { LinkOptions } from '../link-options';
import { Alert, InlineNote } from '../ui-bits';

export interface KeyLinkTarget {
  id: number;
  name: string;
}

export interface KeyLinkDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  aggregate: Aggregate;
  keyView: KeyLinkTarget | null;
  onCopy: (input: AggregateLinkRequest) => Promise<string>;
}

interface FormatsState {
  formats: RuleFormat[];
  loading: boolean;
  loadError: string;
}

/** 格式列表来自聚合列表 meta；与聚合页共享同一 query 缓存。 */
function useSubstoreFormats(open: boolean): FormatsState {
  const query = useQuery({
    queryKey: queryKeys.aggregatesList({ pageSize: 200 }),
    queryFn: () => api.aggregates({ pageSize: 200 }),
    enabled: open,
    staleTime: 60_000,
  });
  return {
    formats: query.data?.meta.formats ?? [],
    loading: open && query.isPending,
    loadError: open && query.isError ? errorMessage(query.error) : '',
  };
}

interface LinkFormState {
  target: string;
  setTarget: (value: string) => void;
  options: Record<string, boolean>;
  setOptions: (value: Record<string, boolean>) => void;
  error: string;
  setError: (value: string) => void;
  busy: boolean;
  setBusy: (value: boolean) => void;
}

function useLinkForm(open: boolean, keyId: number | undefined): LinkFormState {
  const [target, setTarget] = React.useState(DEFAULT_LINK_FORMAT_ID);
  const [options, setOptions] = React.useState<Record<string, boolean>>({});
  const [error, setError] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => {
    if (!open) return;
    setTarget(DEFAULT_LINK_FORMAT_ID);
    setOptions({});
    setError('');
    setBusy(false);
  }, [open, keyId]);
  return { target, setTarget, options, setOptions, error, setError, busy, setBusy };
}

function activeOptions(options: Record<string, boolean>): AggregateLinkRequest {
  const input: AggregateLinkRequest = {};
  if (options.includeUnsupportedProxy) input.includeUnsupportedProxy = true;
  if (options.prettyYaml) input.prettyYaml = true;
  if (options.noFlow) input.noFlow = true;
  return input;
}

function keyIdentity(keyView: KeyLinkTarget | null, aggregate: Aggregate): string {
  return keyView ? `密钥「${keyView.name}」· ${aggregate.name}` : aggregate.name;
}

function KeyLinkBody({ form, formats }: { form: LinkFormState; formats: FormatsState }) {
  return (
    <DialogBody className="flex flex-col gap-3">
      <Alert tone="warn" title="链接包含访问密钥">
        请勿公开分享；复制会写入审计，完整链接只进剪贴板。
      </Alert>
      {formats.loading ? <InlineNote>正在加载输出格式…</InlineNote> : null}
      {formats.loadError ? (
        <Alert tone="danger" title="格式列表加载失败">
          {formats.loadError}
        </Alert>
      ) : null}
      {formats.formats.length > 0 ? (
        <LinkOptions
          target={form.target}
          options={form.options}
          formats={orderLinkFormats(formats.formats)}
          disabled={form.busy}
          onTarget={form.setTarget}
          onOptions={form.setOptions}
        />
      ) : null}
      {form.error ? (
        <Alert tone="danger" title="复制失败">
          {form.error}
        </Alert>
      ) : null}
    </DialogBody>
  );
}

export function KeyLinkDialog({
  open,
  onOpenChange,
  aggregate,
  keyView,
  onCopy,
}: KeyLinkDialogProps) {
  const form = useLinkForm(open, keyView?.id);
  const formats = useSubstoreFormats(open);
  const ready = formats.formats.length > 0 && !formats.loading && !form.busy;
  const copy = async () => {
    if (!ready) return;
    form.setBusy(true);
    form.setError('');
    const message = await onCopy({ format: form.target, ...activeOptions(form.options) });
    form.setBusy(false);
    if (message) form.setError(message);
    else onOpenChange(false);
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md" data-testid="dialog-key-link" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>复制密钥链接</DialogTitle>
          <DialogDescription className="truncate">
            {keyIdentity(keyView, aggregate)}
          </DialogDescription>
        </DialogHeader>
        <KeyLinkBody form={form} formats={formats} />
        <DialogFooter>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
          <Button
            variant="primary"
            loading={form.busy}
            disabled={!ready}
            onClick={() => void copy()}
          >
            复制链接
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
