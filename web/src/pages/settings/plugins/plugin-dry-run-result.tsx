import { useMemo, useState } from 'react';
import { LazyCodeEditor } from '@/components/common/lazy-code-editor';
import { StatusChip } from '@/components/common/status-chip';
import { TruncationNote } from '@/components/common/truncation-note';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { formatBytes } from '@/lib/format';
import {
  editorLanguageForContentType,
  truncatePreview,
  type DryRunContentType,
} from './plugin-model';

export interface PluginDryRunResultProps {
  content: string;
  contentType: DryRunContentType;
  output: string;
  inputBytes: number;
  outputBytes?: number;
  durationMs: number;
}

type ResultTab = 'diff' | 'output';

function DryRunStats({
  changed,
  inputBytes,
  outputBytes,
  durationMs,
}: {
  changed: boolean;
  inputBytes: number;
  outputBytes?: number;
  durationMs: number;
}) {
  return (
    <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-meta">
      <StatusChip tone={changed ? 'accent' : 'neutral'} testId="plugin-dryrun-change">
        {changed ? '有变化' : '无变化'}
      </StatusChip>
      <span title={`${inputBytes} 字节`}>输入 {formatBytes(inputBytes)}</span>
      <span title={outputBytes === undefined ? undefined : `${outputBytes} 字节`}>
        输出 {formatBytes(outputBytes)}
      </span>
      <span title={`${durationMs} ms`}>耗时 {durationMs} ms</span>
    </div>
  );
}

function DryRunDiff({
  changed,
  previewInput,
  previewOutput,
  language,
  outputBytes,
}: {
  changed: boolean;
  previewInput: string;
  previewOutput: string;
  language: 'json' | 'yaml' | 'text';
  outputBytes?: number;
}) {
  if (!changed) {
    return <p className="text-meta text-muted">输出与输入相同。</p>;
  }
  if (previewInput === previewOutput) {
    return (
      <p className="text-meta text-muted">
        差异位于预览范围之后；完整输出 {formatBytes(outputBytes)}。
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <p className="text-meta text-muted">删除行带 −，新增行带 +</p>
      <div
        data-testid="plugin-dryrun-diff"
        className="rounded-sm focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-focus"
      >
        <LazyCodeEditor
          readOnly
          diff={previewInput}
          language={language}
          value={previewOutput}
          height="clamp(240px, 40dvh, 360px)"
          ariaLabel="试运行差异（只读）"
        />
      </div>
    </div>
  );
}

function DryRunTabs({
  changed,
  previewInput,
  previewOutput,
  outputBytes,
  language,
  tab,
  onTabChange,
}: {
  changed: boolean;
  previewInput: string;
  previewOutput: string;
  outputBytes?: number;
  language: 'json' | 'yaml' | 'text';
  tab: ResultTab;
  onTabChange: (tab: ResultTab) => void;
}) {
  return (
    <Tabs
      value={tab}
      onValueChange={(value) => onTabChange(value === 'diff' ? 'diff' : 'output')}
      className="flex flex-col gap-3"
    >
      <TabsList aria-label="试运行结果视图">
        <TabsTrigger value="diff">差异</TabsTrigger>
        <TabsTrigger value="output">输出</TabsTrigger>
      </TabsList>
      <TabsContent value="diff" className="mt-0">
        <DryRunDiff
          changed={changed}
          previewInput={previewInput}
          previewOutput={previewOutput}
          language={language}
          outputBytes={outputBytes}
        />
      </TabsContent>
      <TabsContent value="output" className="mt-0">
        <div
          data-testid="plugin-dryrun-output"
          className="rounded-sm focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-focus"
        >
          <LazyCodeEditor
            readOnly
            language={language}
            value={previewOutput}
            height="clamp(200px, 36dvh, 320px)"
            ariaLabel="试运行输出（只读）"
          />
        </div>
      </TabsContent>
    </Tabs>
  );
}

export function PluginDryRunResult({
  content,
  contentType,
  output,
  inputBytes,
  outputBytes,
  durationMs,
}: PluginDryRunResultProps) {
  const changed = output !== content;
  const [tab, setTab] = useState<ResultTab>(changed ? 'diff' : 'output');
  const inputPreview = useMemo(() => truncatePreview(content), [content]);
  const outputPreview = useMemo(() => truncatePreview(output), [output]);
  const truncated = inputPreview.truncated || outputPreview.truncated;
  const language = editorLanguageForContentType(contentType);
  return (
    <div className="flex flex-col gap-3">
      <DryRunStats
        changed={changed}
        inputBytes={inputBytes}
        outputBytes={outputBytes}
        durationMs={durationMs}
      />
      {truncated ? (
        <TruncationNote testId="plugin-dryrun-truncation">
          内容较大，仅预览前 64 KiB / 400 行；完整输入 {formatBytes(inputBytes)}、输出{' '}
          {formatBytes(outputBytes)}
        </TruncationNote>
      ) : null}
      <DryRunTabs
        changed={changed}
        previewInput={inputPreview.text}
        previewOutput={outputPreview.text}
        outputBytes={outputBytes}
        language={language}
        tab={tab}
        onTabChange={setTab}
      />
    </div>
  );
}
