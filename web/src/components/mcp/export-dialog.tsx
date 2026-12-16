import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download, FileJson, ShieldAlert } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { LazyCodeEditor } from '@/components/common/lazy-code-editor';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { CopyButton } from '@/components/common/copy-button';
import { ErrorState } from '@/components/common/error-state';
import { LoadingState } from '@/components/common/loading-state';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import { toast } from '@/lib/toast';
import { buildExportParams, exportFileName } from './endpoint';
import {
  MCP_EXPORT_FORMATS,
  downloadTextFile,
  exportEndpointUrl,
  exportPreview,
  exportWarnings,
  plaintextExportNotice,
  type ExportFormat,
  type ExportResult,
  type ExportVariable,
} from './export-model';
import type { McpExportDialogProps } from './types';

const EXPORT_CARD =
  'flex cursor-pointer items-start gap-2 rounded-sm border border-border bg-surface p-2.5 hover:border-border-control';
const EXPORT_CARD_WARN =
  'flex cursor-pointer items-start gap-2 rounded-sm border border-warn/50 bg-warn-soft/40 p-2.5';
const PLACEHOLDER_ID = 'mcp-export-plaintext-placeholder';
const PLAINTEXT_ID = 'mcp-export-plaintext-plaintext';

function renderFormatOptions({
  format,
  onFormatChange,
}: {
  format: ExportFormat;
  onFormatChange: (value: ExportFormat) => void;
}) {
  return (
    <div>
      <div className="eyebrow mb-1.5">导出格式</div>
      <RadioGroup
        value={format}
        onValueChange={(value) => onFormatChange(value as ExportFormat)}
        className="sm:grid-cols-2"
      >
        {MCP_EXPORT_FORMATS.map((item) => {
          const id = `mcp-export-format-${item.value}`;
          return (
            <label key={item.value} htmlFor={id} className={EXPORT_CARD}>
              <RadioGroupItem id={id} value={item.value} className="mt-0.5" />
              <span className="min-w-0">
                <span className="block text-body font-medium text-text">{item.label}</span>
                <span className="mt-0.5 block text-meta text-muted">{item.hint}</span>
              </span>
            </label>
          );
        })}
      </RadioGroup>
    </div>
  );
}

function renderPlaintextOptions({
  plaintext,
  onPlaintextChange,
}: {
  plaintext: boolean;
  onPlaintextChange: (value: boolean) => void;
}) {
  return (
    <div>
      <div className="eyebrow mb-1.5">敏感字段</div>
      <RadioGroup
        value={plaintext ? 'plaintext' : 'placeholder'}
        onValueChange={(value) => onPlaintextChange(value === 'plaintext')}
        className="sm:grid-cols-2"
      >
        <label htmlFor={PLACEHOLDER_ID} className={EXPORT_CARD}>
          <RadioGroupItem id={PLACEHOLDER_ID} value="placeholder" className="mt-0.5" />
          <span>
            <span className="block text-body font-medium text-text">占位符（默认）</span>
            <span className="mt-0.5 block text-meta text-muted">
              env/headers 输出 ${'{VAR}'}，Token 永不导出。
            </span>
          </span>
        </label>
        <label htmlFor={PLAINTEXT_ID} className={EXPORT_CARD_WARN}>
          <RadioGroupItem id={PLAINTEXT_ID} value="plaintext" className="mt-0.5" />
          <span>
            <span className="flex items-center gap-1 text-body font-medium text-warn">
              <ShieldAlert aria-hidden className="size-3.5" />
              明文
            </span>
            <span className="mt-0.5 block text-meta text-muted">
              需二次确认，env/headers 会以真实值导出。
            </span>
          </span>
        </label>
      </RadioGroup>
    </div>
  );
}

function ExportControls({
  format,
  onFormatChange,
  plaintext,
  onPlaintextChange,
  url,
}: {
  format: ExportFormat;
  onFormatChange: (value: ExportFormat) => void;
  plaintext: boolean;
  onPlaintextChange: (value: boolean) => void;
  url: string;
}) {
  return (
    <div className="flex flex-col gap-3">
      {renderFormatOptions({ format, onFormatChange })}
      {renderPlaintextOptions({ plaintext, onPlaintextChange })}
      <div className="flex min-w-0 flex-wrap items-center gap-2 text-meta text-muted">
        <span className="shrink-0">端点地址</span>
        <code className="min-w-0 break-all font-mono text-text-soft">{url || '—'}</code>
        {url ? <CopyButton value={url} label="复制地址" size="sm" /> : null}
      </div>
    </div>
  );
}

function ExportVariables({ variables }: { variables: ExportVariable[] }) {
  if (!variables.length) return null;
  return (
    <div className="rounded-sm border border-border-soft bg-surface-sunken p-2.5">
      <div className="eyebrow mb-1">需要替换的变量</div>
      <ul className="flex flex-col gap-1">
        {variables.map((item) => (
          <li
            key={`${item.name}:${item.key ?? ''}`}
            className="flex flex-wrap items-center gap-1.5"
          >
            <code className="break-all font-mono text-meta text-accent">{`\${${item.name}}`}</code>
            <Badge>{item.kind ?? 'env'}</Badge>
            <span className="break-all text-meta text-muted">
              {item.serverName ? `${item.serverName} · ` : ''}
              {item.key}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ExportPreview({
  loading,
  error,
  result,
  preview,
  plaintext,
  onRetry,
}: {
  loading: boolean;
  error: unknown;
  result: ExportResult | undefined;
  preview: string;
  plaintext: boolean;
  onRetry: () => void;
}) {
  const warnings = exportWarnings(result);
  return (
    <div className="flex min-h-0 flex-col gap-2">
      {loading ? <LoadingState variant="form" rows={6} /> : null}
      {error ? <ErrorState compact error={error} onRetry={onRetry} /> : null}
      {result ? (
        <>
          {plaintext ? (
            <p
              role="alert"
              className="rounded-sm border border-warn/50 bg-warn-soft px-2.5 py-2 text-body text-warn"
            >
              {plaintextExportNotice()}
            </p>
          ) : null}
          {warnings.map((message) => (
            <p key={message} className="text-meta text-warn">
              {message}
            </p>
          ))}
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="accent">{result.format}</Badge>
            <span className="text-meta text-muted">共 {result.serverCount ?? 0} 个 MCP 条目</span>
            {result.notice ? <span className="text-meta text-dim">{result.notice}</span> : null}
          </div>
          <LazyCodeEditor
            language="json"
            value={preview}
            readOnly
            height={300}
            ariaLabel="MCP 导出配置预览"
          />
          <ExportVariables variables={result.variables ?? []} />
        </>
      ) : null}
    </div>
  );
}

function ExportDialogHeader({ name }: { name: string }) {
  return (
    <DialogHeader>
      <DialogTitle className="flex items-center gap-2">
        <FileJson aria-hidden className="size-4 text-accent" />
        导出 MCP 配置 · {name}
      </DialogTitle>
      <DialogDescription>
        Token 永不导出；默认输出占位符，明文导出需二次确认且不会持久化。
      </DialogDescription>
    </DialogHeader>
  );
}

function renderExportDialogBody({
  format,
  onFormatChange,
  plaintext,
  onPlaintextChange,
  url,
  loading,
  error,
  result,
  preview,
  onRetry,
}: {
  format: ExportFormat;
  onFormatChange: (value: ExportFormat) => void;
  plaintext: boolean;
  onPlaintextChange: (value: boolean) => void;
  url: string;
  loading: boolean;
  error: unknown;
  result: ExportResult | undefined;
  preview: string;
  onRetry: () => void;
}) {
  return (
    <>
      <ExportControls
        format={format}
        onFormatChange={onFormatChange}
        plaintext={plaintext}
        onPlaintextChange={onPlaintextChange}
        url={url}
      />
      <ExportPreview
        loading={loading}
        error={error}
        result={result}
        preview={preview}
        plaintext={plaintext}
        onRetry={onRetry}
      />
    </>
  );
}

function ExportDialogFooter({
  onClose,
  preview,
  onDownload,
}: {
  onClose: () => void;
  preview: string;
  onDownload: () => void;
}) {
  return (
    <DialogFooter>
      <Button variant="secondary" onClick={onClose}>
        关闭
      </Button>
      <CopyButton value={preview} label="复制 JSON" variant="secondary" disabled={!preview} />
      <Button variant="primary" onClick={onDownload} disabled={!preview}>
        <Download aria-hidden className="size-3.5" />
        下载 JSON
      </Button>
    </DialogFooter>
  );
}

function PlaintextExportConfirm({
  open,
  onOpenChange,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}) {
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title="导出明文配置？"
      description="将包含该 MCP 的 env/headers 真实值；导出内容只存在当前弹窗内存，关闭即清除，请勿公开分享。"
      tone="danger"
      confirmLabel="确认明文导出"
      requireCheckbox="我了解将包含 env/headers 值"
      onConfirm={onConfirm}
    />
  );
}

export function McpExportDialog({ open, onOpenChange, endpoint }: McpExportDialogProps) {
  const [format, setFormat] = React.useState<ExportFormat>('claude');
  const [plaintext, setPlaintext] = React.useState(false);
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const exportQuery = useQuery({
    queryKey: queryKeys.mcpExport({
      target: endpoint.type,
      id: endpoint.id,
      format,
      plaintext,
    }),
    queryFn: () => api.exportMcpConfig(buildExportParams(endpoint, format, plaintext)),
    enabled: open,
    gcTime: plaintext ? 0 : undefined,
  });
  const result = exportQuery.data?.data;
  const preview = exportPreview(result);
  const url = exportEndpointUrl(result);
  const close = () => {
    setPlaintext(false);
    setConfirmOpen(false);
    onOpenChange(false);
  };
  const download = () => {
    downloadTextFile(exportFileName(endpoint, format), preview);
    toast.success('导出文件已生成', exportFileName(endpoint, format));
  };
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? onOpenChange(true) : close())}>
      <DialogContent size="lg" className="max-w-[840px]" data-testid="dialog-mcp-export">
        <ExportDialogHeader name={endpoint.name} />
        <DialogBody className="flex flex-col gap-3">
          {renderExportDialogBody({
            format,
            onFormatChange: setFormat,
            plaintext,
            onPlaintextChange: (value) => (value ? setConfirmOpen(true) : setPlaintext(false)),
            url,
            loading: exportQuery.isPending,
            error: exportQuery.isError ? exportQuery.error : null,
            result,
            preview,
            onRetry: () => void exportQuery.refetch(),
          })}
        </DialogBody>
        <ExportDialogFooter onClose={close} preview={preview} onDownload={download} />
      </DialogContent>
      <PlaintextExportConfirm
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        onConfirm={() => {
          setConfirmOpen(false);
          setPlaintext(true);
        }}
      />
    </Dialog>
  );
}
