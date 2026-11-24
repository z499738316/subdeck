import { useEffect, useState } from 'react';
import { Volume2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { LoadingState } from '@/components/common/loading-state';
import { StatusLamp } from '@/components/common/status-lamp';
import { formatNumber } from '@/lib/format';
import type { AiModelEditor } from './use-ai-model-editor';
import type { TestEndpointResult } from './types';

const AUDIO_LIMIT = 2 * 1024 * 1024;

function AudioPreview({
  base64,
  contentType,
  bytes,
  errorCode,
}: {
  base64: string;
  contentType: string;
  bytes?: number;
  errorCode?: string;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const estimated = bytes ?? Math.floor((base64.length * 3) / 4);
    if (estimated > AUDIO_LIMIT) {
      setError('试听音频超过 2MB，已停止加载');
      return;
    }
    let created: string | null = null;
    try {
      const binary = atob(base64);
      const buffer = new Uint8Array(binary.length);
      for (let index = 0; index < binary.length; index += 1)
        buffer[index] = binary.charCodeAt(index);
      created = URL.createObjectURL(new Blob([buffer], { type: contentType || 'audio/mpeg' }));
      setUrl(created);
    } catch {
      setError('音频数据无法解析');
    }
    return () => {
      if (created) URL.revokeObjectURL(created);
    };
  }, [base64, bytes, contentType]);

  if (errorCode) return <p className="text-meta text-warn">试听失败：{errorCode}</p>;
  if (error) {
    return (
      <p role="alert" className="text-meta text-warn">
        {error}
      </p>
    );
  }
  if (!url) return null;
  return (
    <div className="flex flex-col gap-1">
      {/* eslint-disable-next-line jsx-a11y/media-has-caption -- TTS 试听为运行时生成的单次内存 Blob（≤2MB），无字幕轨道来源；试听文本与状态已由结果面板正文提供，本批仅此 1 处。 */}
      <audio controls src={url} className="w-full max-w-[420px]" />
      <span className="text-meta text-muted">
        <Volume2 aria-hidden className="mr-1 inline size-3.5" />
        Blob 内存试听，关闭结果或离开页面即释放
        {bytes ? ` · ${formatNumber(bytes)} bytes` : ''}
      </span>
    </div>
  );
}

function endpointResults(results: TestEndpointResult[]) {
  return (
    <ul className="flex flex-col gap-1">
      {results.map((item, index) => (
        <li
          key={`${item.type ?? 'endpoint'}-${index}`}
          className="flex flex-wrap items-center gap-2 rounded-sm border border-border-soft bg-surface-sunken px-2 py-1.5 text-meta"
        >
          <span className="font-mono text-text-soft">{item.type ?? item.label ?? '端点'}</span>
          <StatusLamp status={item.error ? 'error' : 'ok'} label={item.error ? '失败' : '通过'} />
          {typeof item.status === 'number' ? (
            <span className="text-muted">HTTP {item.status}</span>
          ) : null}
          {typeof item.latencyMs === 'number' ? (
            <span className="text-muted">{item.latencyMs} ms</span>
          ) : null}
          {item.error ? <span className="text-danger">{item.error}</span> : null}
        </li>
      ))}
    </ul>
  );
}

function ResultSummary({ editor }: { editor: AiModelEditor }) {
  const result = editor.testResult;
  if (!result) return null;
  const warnings = editor.testWarnings;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-3">
        <StatusLamp
          status={result.ok ? 'ok' : 'error'}
          label={result.ok ? '连接成功' : '连接失败'}
        />
        {result.model ? (
          <span className="font-mono text-meta text-text-soft">{result.model}</span>
        ) : null}
        {result.protocol ? (
          <span className="text-meta text-muted">协议：{result.protocol}</span>
        ) : null}
        {typeof result.latencyMs === 'number' ? (
          <span className="text-meta text-muted">延迟：{result.latencyMs} ms</span>
        ) : null}
        {typeof result.status === 'number' ? (
          <span className="text-meta text-muted">HTTP {result.status}</span>
        ) : null}
      </div>
      {result.results?.length ? endpointResults(result.results) : null}
      {warnings.length ? (
        <ul className="list-disc space-y-0.5 pl-5 text-meta text-warn">
          {warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      ) : null}
      {result.audio ? (
        <AudioPreview
          base64={result.audio}
          contentType={result.audioContentType ?? 'audio/mpeg'}
          bytes={result.audioBytes}
          errorCode={result.audioError?.code}
        />
      ) : result.audioError?.code ? (
        <p className="text-meta text-warn">试听失败：{result.audioError.code}</p>
      ) : null}
    </div>
  );
}

export function TestResultPanel({ editor }: { editor: AiModelEditor }) {
  const active = editor.testing || Boolean(editor.testError) || Boolean(editor.testResult);
  if (!active) return null;
  return (
    <div
      role="status"
      className="flex flex-col gap-2 rounded-sm border border-border-soft bg-surface-sunken p-3"
      data-testid="test-result-panel"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-label font-medium text-text-soft">测试连接结果</span>
        <Button variant="ghost" size="sm" onClick={editor.clearTest}>
          关闭结果
        </Button>
      </div>
      {editor.testing ? <LoadingState variant="line" label="正在测试连接" /> : null}
      {editor.testError ? (
        <p
          role="alert"
          className="rounded-sm border border-danger/40 bg-danger-soft px-2.5 py-2 text-body text-danger"
        >
          {editor.testError}
        </p>
      ) : null}
      <ResultSummary editor={editor} />
    </div>
  );
}
