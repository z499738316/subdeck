/**
 * 产出详情内容分区（Phase 3 批 3，02-ui §4.4）：报表「最近报告」与复盘「正文｜取证草稿」
 * 分段（Tabs，状态不持久化、关闭即回正文）；未生成空态与原因行；导出按钮（本地 Blob）。
 * 定义 / 正文一律按不可信内容消费：只读白名单字段，经 OutputContentText 渲染。
 */
import * as React from 'react';
import { Download } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { formatRelative } from '@/lib/format';
import { toast } from '@/lib/toast';
import { formatDateTimeShort } from './workbench-model';
import { downloadOutputMarkdown, type OutputExportKind } from './output-export';
import { OutputContentText } from './output-content-text';
import type { OutputDetail } from './use-outputs';

export interface OutputContentSectionProps {
  detail: OutputDetail;
  schedulerEnabled: boolean | null;
  /** 初始页签（仅「查看草稿」的内存态参数；不写 URL、不持久化）。 */
  initialTab?: 'body' | 'draft';
  onAdoptDraft?(item: OutputDetail): void;
}

const DRAFT_ADOPT_LIMIT = 20_000;
const DRAFT_ADOPT_NOTE = '草稿超过 20000 字，无法直接采用；可导出后手动整理';

function readRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function relativeOf(ms: number | null): string {
  return ms === null ? '—' : formatRelative(new Date(ms).toISOString());
}

function reportEmptyReason(detail: OutputDetail, schedulerEnabled: boolean | null): string {
  if (!detail.enabled) return '产出停用中';
  if (schedulerEnabled === false) return '自动运行未开启';
  return '到达计划时间后自动生成';
}

function draftEmptyReason(
  detail: OutputDetail,
  definition: Record<string, unknown>,
  schedulerEnabled: boolean | null,
): string {
  if (!detail.enabled) return '产出停用中';
  if (schedulerEnabled === false) return '自动运行未开启';
  const sourceEventId = definition.sourceEventId;
  if (typeof sourceEventId !== 'number' || !Number.isInteger(sourceEventId) || sourceEventId < 1) {
    return '未关联状态页事件';
  }
  return '关联事件恢复后自动生成';
}

/** 导出按钮 + 就地错误（导出失败 / 超限 role=alert）。 */
function ExportControl({
  kind,
  title,
  ariaLabel,
  text,
  timeMs,
}: {
  kind: OutputExportKind;
  title: string;
  ariaLabel: string;
  text: string;
  timeMs: number | null;
}): React.ReactElement {
  const [error, setError] = React.useState<string | null>(null);
  const onExport = (): void => {
    setError(null);
    const result = downloadOutputMarkdown({ kind, title, text, timeMs });
    if (result.ok) {
      toast.success(`开始下载 ${result.fileName}`);
      return;
    }
    setError(result.reason === 'too_large' ? '内容超过 128 KiB，无法导出' : '导出失败：请稍后重试');
  };
  return (
    <div className="flex flex-col items-end">
      <Button
        variant="ghost"
        size="sm"
        aria-label={ariaLabel}
        data-testid="output-export"
        onClick={onExport}
      >
        <Download aria-hidden className="size-4" />
        导出
      </Button>
      {error !== null ? (
        <p role="alert" data-testid="output-export-error" className="mt-1 text-meta text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function EmptyBlock({
  testId,
  title,
  reason,
}: {
  testId: string;
  title: string;
  reason: string;
}): React.ReactElement {
  return (
    <div className="py-1" data-testid={testId}>
      <p className="text-meta text-muted">{title}</p>
      <p className="text-hint text-dim">{reason}</p>
    </div>
  );
}

function ReportSection({
  detail,
  schedulerEnabled,
}: {
  detail: OutputDetail;
  schedulerEnabled: boolean | null;
}): React.ReactElement {
  const content = detail.content ?? '';
  const hasContent = content !== '';
  const generatedTitle =
    detail.lastGeneratedAt === null ? '—' : formatDateTimeShort(detail.lastGeneratedAt);
  return (
    <section aria-labelledby="output-report-title" data-testid="output-report">
      <div className="mb-2 flex items-start justify-between gap-2">
        <h3
          id="output-report-title"
          className="min-w-0 break-words text-sm font-medium text-text"
          title={generatedTitle}
        >
          最近报告 · {relativeOf(detail.lastGeneratedAt)}
        </h3>
        {hasContent ? (
          <ExportControl
            kind="report"
            title={detail.title}
            ariaLabel={`导出报表「${detail.title}」`}
            text={content}
            timeMs={detail.lastGeneratedAt}
          />
        ) : null}
      </div>
      {hasContent ? (
        <OutputContentText content={content} />
      ) : (
        <EmptyBlock
          testId="output-report-empty"
          title="尚未生成报告"
          reason={reportEmptyReason(detail, schedulerEnabled)}
        />
      )}
    </section>
  );
}

function draftBanner(timeMs: number | null): React.ReactElement {
  return (
    <div
      className="sticky top-0 z-10 mb-2 flex items-center gap-2 border-b border-border-soft bg-surface-raised py-1.5"
      data-testid="output-draft-banner"
    >
      <Badge outlined tone="accent" className="shrink-0">
        取证草稿
      </Badge>
      <span
        className="min-w-0 truncate text-meta text-muted"
        title={`草稿由系统按取证记录生成，仅供编辑参考 · 生成于 ${relativeOf(timeMs)}`}
      >
        草稿由系统按取证记录生成，仅供编辑参考 · 生成于 {relativeOf(timeMs)}
      </span>
    </div>
  );
}

function PostmortemHeader({
  detail,
  currentText,
  currentKind,
  currentLabel,
  currentTime,
}: {
  detail: OutputDetail;
  currentText: string;
  currentKind: OutputExportKind;
  currentLabel: string;
  currentTime: number | null;
}): React.ReactElement {
  return (
    <div className="flex items-start justify-between gap-2">
      <TabsList aria-label="复盘内容" data-testid="output-content-tabs">
        <TabsTrigger value="body">正文</TabsTrigger>
        <TabsTrigger value="draft">取证草稿</TabsTrigger>
      </TabsList>
      {currentText !== '' ? (
        <ExportControl
          kind={currentKind}
          title={detail.title}
          ariaLabel={`${currentLabel}「${detail.title}」`}
          text={currentText}
          timeMs={currentTime}
        />
      ) : null}
    </div>
  );
}

function AdoptDraftControl({
  detail,
  draft,
  onAdoptDraft,
}: {
  detail: OutputDetail;
  draft: string;
  onAdoptDraft?: (item: OutputDetail) => void;
}): React.ReactElement | null {
  const noteId = React.useId();
  if (draft === '') return null;
  const tooLong = Array.from(draft).length > DRAFT_ADOPT_LIMIT;
  return (
    <div className="mb-2 flex flex-col items-end gap-1">
      <div className="flex justify-end">
        <Button
          variant="secondary"
          size="sm"
          data-testid="output-adopt-draft"
          aria-label={`采用产出「${detail.title}」的取证草稿为正文 · 采用为正文`}
          disabled={tooLong}
          title={tooLong ? DRAFT_ADOPT_NOTE : undefined}
          aria-describedby={tooLong ? noteId : undefined}
          onClick={() => {
            if (tooLong) return;
            onAdoptDraft?.(detail);
          }}
        >
          采用为正文
        </Button>
      </div>
      {tooLong ? (
        <p id={noteId} data-testid="output-adopt-draft-note" className="text-hint text-dim">
          {DRAFT_ADOPT_NOTE}
        </p>
      ) : null}
    </div>
  );
}

function PostmortemSection({
  detail,
  schedulerEnabled,
  initialTab = 'body',
  onAdoptDraft,
}: {
  detail: OutputDetail;
  schedulerEnabled: boolean | null;
  initialTab?: 'body' | 'draft';
  onAdoptDraft?: (item: OutputDetail) => void;
}): React.ReactElement {
  const definition = readRecord(detail.definition);
  const markdown = typeof definition.markdown === 'string' ? definition.markdown : '';
  const draft = detail.content ?? '';
  const [tab, setTab] = React.useState<'body' | 'draft'>(initialTab);
  const currentText = tab === 'body' ? markdown : draft;
  const currentKind: OutputExportKind = tab === 'body' ? 'postmortem_body' : 'postmortem_draft';
  const currentLabel = tab === 'body' ? '导出复盘正文' : '导出复盘取证草稿';
  const currentTime = tab === 'body' ? detail.updatedAt : detail.lastGeneratedAt;
  return (
    <section aria-labelledby="output-postmortem-title" data-testid="output-postmortem">
      <h3 id="output-postmortem-title" className="sr-only">
        复盘内容
      </h3>
      <Tabs value={tab} onValueChange={(value) => setTab(value === 'draft' ? 'draft' : 'body')}>
        <PostmortemHeader
          detail={detail}
          currentText={currentText}
          currentKind={currentKind}
          currentLabel={currentLabel}
          currentTime={currentTime}
        />
        <TabsContent value="body">
          {markdown !== '' ? (
            <OutputContentText content={markdown} />
          ) : (
            <EmptyBlock
              title="还没有正文"
              reason="在对话中描述即可补充"
              testId="output-body-empty"
            />
          )}
        </TabsContent>
        <TabsContent value="draft">
          {draftBanner(detail.lastGeneratedAt)}
          <AdoptDraftControl detail={detail} draft={draft} onAdoptDraft={onAdoptDraft} />
          {draft !== '' ? (
            <OutputContentText content={draft} />
          ) : (
            <EmptyBlock
              testId="output-draft-empty"
              title="草稿尚未生成"
              reason={draftEmptyReason(detail, definition, schedulerEnabled)}
            />
          )}
        </TabsContent>
      </Tabs>
    </section>
  );
}

export function OutputContentSection({
  detail,
  schedulerEnabled,
  initialTab = 'body',
  onAdoptDraft,
}: OutputContentSectionProps): React.ReactElement {
  if (detail.type === 'report') {
    return <ReportSection detail={detail} schedulerEnabled={schedulerEnabled} />;
  }
  if (detail.type === 'postmortem') {
    return (
      <PostmortemSection
        detail={detail}
        schedulerEnabled={schedulerEnabled}
        initialTab={initialTab}
        onAdoptDraft={onAdoptDraft}
      />
    );
  }
  return <></>;
}
