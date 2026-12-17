import type * as React from 'react';
import { Button } from '@/components/ui/button';
import { CopyButton } from '@/components/common/copy-button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import type { AiSamplingSampleView } from '@/lib/contracts/generated';
import { formatDateTime } from '@/lib/format';
import {
  ABORT_STAGE_LABELS,
  ENDPOINT_LABELS,
  PROTOCOL_LABELS,
  USAGE_SOURCE_LABELS,
  formatMs,
  responseTypeLabel,
  samplingErrorDisplayLabel,
  stopReasonLabel,
} from './ai-sampling-model';
import { statusText } from './ai-sampling-status';

function value(text: string | number | null | undefined, fallback = '—'): string {
  if (text === null || text === undefined || text === '') return fallback;
  return String(text);
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="contents">
      <dt className="text-meta text-muted">{label}</dt>
      <dd className="min-w-0 break-words font-mono text-meta text-text-soft">{children}</dd>
    </div>
  );
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section aria-labelledby={`sampling-${title}`}>
      <h3 id={`sampling-${title}`} className="mb-2 text-label font-semibold text-text">
        {title}
      </h3>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-2">{children}</dl>
    </section>
  );
}

function RequestSection({ sample }: { sample: AiSamplingSampleView }) {
  return (
    <Group title="请求">
      <Row label="时间">{formatDateTime(sample.createdAt)}</Row>
      <Row label="请求 ID">
        <span className="break-all">{value(sample.requestId)}</span>
        <CopyButton
          value={sample.requestId}
          label="复制请求 ID"
          aria-label="复制请求 ID"
          disabled={!sample.requestId}
        />
      </Row>
      <Row label="聚合">{value(sample.aggregateName)}</Row>
      <Row label="AI 资源">{value(sample.resourceName)}</Row>
      <Row label="客户端模型">{value(sample.clientModel)}</Row>
      <Row label="上游模型">{value(sample.upstreamModel)}</Row>
      <Row label="协议">{PROTOCOL_LABELS[sample.protocol] || '—'}</Row>
      <Row label="端点类型">{ENDPOINT_LABELS[sample.endpointType] || '—'}</Row>
      <Row label="传输方式">{sample.isStream ? '流式' : '非流式'}</Row>
    </Group>
  );
}

function UpstreamSection({ sample }: { sample: AiSamplingSampleView }) {
  return (
    <Group title="上游与候选">
      <Row label="候选/尝试">
        {sample.candidateIndex} / {sample.attempts}
      </Row>
      <Row label="上游状态码">{sample.upstreamStatus > 0 ? sample.upstreamStatus : '—'}</Row>
      <Row label="客户端状态码">{statusText(sample.clientStatus)}</Row>
      <Row label="响应类型">{responseTypeLabel(sample.responseType)}</Row>
      <Row label="用量来源">{USAGE_SOURCE_LABELS[sample.usageSource] || '—'}</Row>
    </Group>
  );
}

function UsageSection({ sample }: { sample: AiSamplingSampleView }) {
  return (
    <Group title="延迟与用量">
      <Row label="首字节">{formatMs(sample.firstByteMs)}</Row>
      <Row label="总耗时">{formatMs(sample.durationMs)}</Row>
      <Row label="输入 Token">{sample.inputTokens}</Row>
      <Row label="输出 Token">{sample.outputTokens}</Row>
      <Row label="缓存读 Token">{sample.cacheReadTokens}</Row>
      <Row label="缓存写 Token">{sample.cacheWriteTokens}</Row>
    </Group>
  );
}

function SummarySection({ sample }: { sample: AiSamplingSampleView }) {
  return (
    <>
      <Group title="请求摘要">
        <Row label="消息条数">{sample.messageCount}</Row>
        <Row label="system 提示">{sample.hasSystem ? '是' : '否'}</Row>
        <Row label="工具数量">{sample.toolCount}</Row>
        <Row label="max_tokens">{sample.maxTokens || '—'}</Row>
      </Group>
      <Group title="响应摘要">
        <Row label="停止原因">{stopReasonLabel(sample.stopReason) || '—'}</Row>
      </Group>
    </>
  );
}

function ErrorSection({ sample }: { sample: AiSamplingSampleView }) {
  return (
    <Group title="错误">
      <Row label="错误类别">
        {sample.errorCategory === 'none' || !sample.errorCategory
          ? '—'
          : samplingErrorDisplayLabel(sample.errorCategory)}
      </Row>
      <Row label="上游错误状态">
        {sample.upstreamErrorStatus > 0 ? sample.upstreamErrorStatus : '—'}
      </Row>
      <Row label="流式错误">{sample.streamError ? '是' : '否'}</Row>
      <Row label="中断阶段">{ABORT_STAGE_LABELS[sample.abortStage] || '—'}</Row>
    </Group>
  );
}

export function SamplingDetail({
  sample,
  onOpenChange,
  onViewAccess,
}: {
  sample: AiSamplingSampleView | null;
  onOpenChange: (open: boolean) => void;
  onViewAccess: (requestId: string) => void;
}) {
  return (
    <Dialog open={sample !== null} onOpenChange={onOpenChange}>
      <DialogContent
        size="lg"
        data-testid="sheet-sampling-sample"
        className="lg:left-auto lg:right-0 lg:top-0 lg:h-dvh lg:max-h-dvh lg:w-[560px] lg:max-w-[560px] lg:translate-x-0 lg:translate-y-0 lg:rounded-none lg:rounded-l-lg"
      >
        <DialogHeader>
          <DialogTitle>采样详情</DialogTitle>
          {sample ? (
            <p className="text-meta text-muted">
              {formatDateTime(sample.createdAt)} · {sample.aggregateName || '未知聚合'}
            </p>
          ) : null}
        </DialogHeader>
        <DialogBody>
          {sample ? (
            <div className="flex flex-col gap-5">
              <RequestSection sample={sample} />
              <UpstreamSection sample={sample} />
              <UsageSection sample={sample} />
              <SummarySection sample={sample} />
              <ErrorSection sample={sample} />
              <p className="text-hint text-dim">
                样本不含提示词、响应正文、工具参数与密钥标识；需要时用请求 ID 到访问日志查看。
              </p>
            </div>
          ) : null}
        </DialogBody>
        <DialogFooter className="flex-row justify-between">
          <Button variant="secondary" size="md" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
          <Button
            size="md"
            disabled={!sample?.requestId}
            title={sample?.requestId ? undefined : '没有请求 ID，无法跳转访问日志'}
            onClick={() => {
              if (sample?.requestId) onViewAccess(sample.requestId);
            }}
          >
            查看访问日志
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
