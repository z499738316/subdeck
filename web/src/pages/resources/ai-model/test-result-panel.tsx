/*
 * 测试连接结果：成功/失败、HTTP/延迟、逐端点结果、warnings、TTS 试听。
 * 旧编辑器/集群结果面板（TestResultPanel）与卡片测试弹窗（TestResultSummary）共用同一渲染。
 */
import { useEffect, useState } from 'react';
import { Volume2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { LoadingState } from '@/components/common/loading-state';
import { StatusLamp } from '@/components/common/status-lamp';
import { formatNumber } from '@/lib/format';
import type { TestEndpointResult, TestResultPayload } from './types';

/** 结构最小视图：旧编辑器与集群编辑器都按此传入测试状态。 */
export interface TestResultEditorView {
  testing: boolean;
  testError: string | null;
  testResult: TestResultPayload | null;
  testWarnings: string[];
  testTargetLabel: string | null;
  testedAt: string | null;
  clearTest: () => void;
  test: () => Promise<void>;
}

const AUDIO_LIMIT = 2 * 1024 * 1024;

export function TestAudioPreview({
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

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function endpointName(item: TestEndpointResult, index: number): string {
  const label = textOf(item.label).trim();
  if (label) return label;
  const type = textOf(item.type).trim();
  return type || `端点 ${index + 1}`;
}

function endpointMethodPath(item: TestEndpointResult): string {
  const method = textOf(item.method).trim().toUpperCase();
  const path = textOf(item.path).trim();
  if (method && path) return `${method} ${path}`;
  if (method) return method;
  return path;
}

function endpointOutcome(item: TestEndpointResult): string {
  if (item.error) return `失败：${item.error}`;
  const status = typeof item.status === 'number' ? `HTTP ${item.status}` : '通过';
  const latency = typeof item.latencyMs === 'number' ? ` · ${item.latencyMs}ms` : '';
  return `${status}${latency}`;
}

function EndpointResults({ results }: { results: TestEndpointResult[] }) {
  return (
    <ul className="flex flex-col gap-1" data-testid="test-endpoint-results">
      {results.map((item, index) => {
        const methodPath = endpointMethodPath(item);
        return (
          <li
            key={`${item.type ?? 'endpoint'}-${index}`}
            data-testid={`test-endpoint-result-${index}`}
            className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-sm border border-border-soft bg-surface-sunken px-2 py-1.5 text-meta"
          >
            <span className="text-text-soft">
              端点 {index + 1}/{results.length}：
            </span>
            <span className="min-w-0 break-words font-mono text-text-soft">
              {endpointName(item, index)}
            </span>
            {methodPath ? <span className="text-muted">{methodPath}</span> : null}
            <StatusLamp status={item.error ? 'error' : 'ok'} label={item.error ? '失败' : '通过'} />
            <span className={item.error ? 'text-danger' : 'text-muted'}>
              {endpointOutcome(item)}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function resultMeta(result: TestResultPayload): string[] {
  const meta: string[] = [];
  if (typeof result.status === 'number') meta.push(`HTTP ${result.status}`);
  if (typeof result.latencyMs === 'number') meta.push(`${result.latencyMs}ms`);
  return meta;
}

export function TestResultSummary({
  result,
  warnings,
  testedAt,
}: {
  result: TestResultPayload;
  warnings: string[];
  testedAt?: string | null;
}) {
  const meta = resultMeta(result);
  return (
    <div className="flex flex-col gap-2" data-testid="test-result-summary">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <StatusLamp
          status={result.ok ? 'ok' : 'error'}
          label={result.ok ? '连接成功' : '连接失败'}
        />
        {result.model ? (
          <span className="text-meta text-text-soft">
            上游模型：<span className="font-mono">{result.model}</span>
          </span>
        ) : null}
        {meta.length ? <span className="text-meta text-muted">{meta.join(' · ')}</span> : null}
        {testedAt ? <span className="text-meta text-muted">测试于 {testedAt}</span> : null}
      </div>
      {result.results?.length ? <EndpointResults results={result.results} /> : null}
      {warnings.length ? (
        <ul className="list-disc space-y-0.5 pl-5 text-meta text-warn">
          {warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      ) : null}
      {result.audio ? (
        <TestAudioPreview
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

export function TestResultPanel({ editor }: { editor: TestResultEditorView }) {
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
        {editor.testTargetLabel ? (
          <span className="text-meta text-muted">测试对象：{editor.testTargetLabel}</span>
        ) : null}
        {editor.testedAt ? (
          <span className="text-meta text-muted">测试于 {editor.testedAt}</span>
        ) : null}
        <div className="ml-auto flex flex-wrap gap-1.5">
          <Button
            variant="secondary"
            size="sm"
            loading={editor.testing}
            disabled={editor.testing}
            onClick={() => void editor.test()}
            data-testid="test-retry"
          >
            重新测试
          </Button>
          <Button variant="ghost" size="sm" onClick={editor.clearTest} data-testid="test-close">
            关闭结果
          </Button>
        </div>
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
      {editor.testResult ? (
        <TestResultSummary
          result={editor.testResult}
          warnings={editor.testWarnings}
          testedAt={editor.testedAt}
        />
      ) : null}
    </div>
  );
}
