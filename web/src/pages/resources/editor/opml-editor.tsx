import { useEffect, useRef, type RefObject } from 'react';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/common/empty-state';
import { FormField } from '@/components/common/form-field';
import { Input } from '@/components/ui/input';
import {
  OPML_CATEGORY_MAX,
  OPML_MAX_FEEDS,
  OPML_TITLE_MAX,
  OPML_URL_MAX,
  addOpmlFeed,
  moveOpmlFeed,
  removeOpmlFeed,
  updateOpmlFeed,
  type OpmlDoc,
  type OpmlFeed,
} from './opml-content';

export interface OpmlEditorProps {
  doc: OpmlDoc;
  issues: string[];
  contentError?: string;
  importErrors?: string[];
  onDismissImportError?: () => void;
  onChange: (doc: OpmlDoc) => void;
  onPreview?: () => void;
}

function opmlFeedsHeader({
  feedCount,
  issueCount,
  onPreview,
  onAdd,
}: {
  feedCount: number;
  issueCount: number;
  onPreview?: () => void;
  onAdd: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="text-label font-medium text-text-soft">
        Feeds
        <span className="ml-2 font-mono text-meta text-muted">
          {feedCount}/{OPML_MAX_FEEDS}
        </span>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {onPreview ? (
          <Button
            variant="secondary"
            size="sm"
            onClick={onPreview}
            disabled={issueCount > 0 || feedCount === 0}
            title={
              feedCount === 0
                ? '添加 Feed 后可预览'
                : issueCount
                  ? '请先修正 OPML 问题'
                  : '预览 XML'
            }
            data-testid="action-preview-opml"
          >
            预览
          </Button>
        ) : null}
        <Button
          variant="secondary"
          size="sm"
          disabled={feedCount >= OPML_MAX_FEEDS}
          onClick={onAdd}
          data-testid="action-add-feed"
        >
          <Plus aria-hidden className="size-3.5" />
          添加 Feed
        </Button>
      </div>
    </div>
  );
}

function OpmlImportError({
  errors,
  errorRef,
  onDismiss,
}: {
  errors?: string[];
  errorRef: RefObject<HTMLDivElement | null>;
  onDismiss?: () => void;
}) {
  if (!errors || errors.length === 0) return null;
  const rest = errors.slice(1, 9);
  const remaining = errors.length - 1 - rest.length;
  return (
    <div
      ref={errorRef}
      role="alert"
      tabIndex={-1}
      data-testid="opml-import-error"
      className="rounded-sm border border-danger/40 bg-danger-soft px-3 py-2 text-meta text-danger"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1 break-words">
          <p className="font-semibold">{errors[0]}</p>
          {rest.length > 0 || remaining > 0 ? (
            <ul className="mt-1 list-inside list-disc space-y-0.5">
              {rest.map((issue, index) => (
                <li key={`${index}-${issue}`}>{issue}</li>
              ))}
              {remaining > 0 ? <li>另有 {remaining} 条…</li> : null}
            </ul>
          ) : null}
        </div>
        <Button variant="ghost" size="sm" onClick={onDismiss} title="关闭导入错误">
          关闭
        </Button>
      </div>
    </div>
  );
}

function OpmlContentError({
  message,
  errorRef,
}: {
  message: string;
  errorRef: RefObject<HTMLDivElement | null>;
}) {
  return (
    <div
      ref={errorRef}
      role="alert"
      tabIndex={-1}
      data-testid="opml-content-error"
      className="rounded-sm border border-danger/40 bg-danger-soft px-3 py-2 text-meta text-danger"
    >
      {message}
    </div>
  );
}

function useOpmlErrorFocus(contentError?: string, importErrors?: string[]) {
  const contentRef = useRef<HTMLDivElement>(null);
  const importRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (contentError) contentRef.current?.focus();
  }, [contentError]);
  useEffect(() => {
    if (importErrors && importErrors.length > 0) importRef.current?.focus();
  }, [importErrors]);
  return { contentRef, importRef };
}

export function OpmlEditor({
  doc,
  issues,
  contentError,
  importErrors,
  onDismissImportError,
  onChange,
  onPreview,
}: OpmlEditorProps) {
  const update = (patch: Partial<OpmlDoc>) => onChange({ ...doc, ...patch });
  const changeFeed = (index: number, patch: Partial<OpmlFeed>) =>
    onChange(updateOpmlFeed(doc, index, patch));
  const { contentRef, importRef } = useOpmlErrorFocus(contentError, importErrors);
  return (
    <div className="flex flex-col gap-3">
      <OpmlImportError
        errors={importErrors}
        errorRef={importRef}
        onDismiss={onDismissImportError}
      />
      <OmplTitle doc={doc} onChange={update} />
      <OpmlIssues issues={issues} />
      {contentError ? <OpmlContentError message={contentError} errorRef={contentRef} /> : null}
      {opmlFeedsHeader({
        feedCount: doc.feeds.length,
        issueCount: issues.length,
        onPreview,
        onAdd: () => onChange(addOpmlFeed(doc)),
      })}
      {doc.feeds.length === 0 ? (
        <EmptyState
          compact
          title="还没有 Feed"
          description="添加订阅源，或从 OPML 文件导入后继续编辑。"
          primary={
            <Button variant="secondary" size="sm" onClick={() => onChange(addOpmlFeed(doc))}>
              添加第一条
            </Button>
          }
        />
      ) : (
        <ol className="flex flex-col gap-2" data-testid="opml-feed-list">
          {doc.feeds.map((feed, index) => (
            <OpmlFeedRow
              key={`${index}-${feed.xmlUrl}`}
              feed={feed}
              index={index}
              total={doc.feeds.length}
              onChange={(patch) => changeFeed(index, patch)}
              onMove={(delta) => onChange(moveOpmlFeed(doc, index, delta))}
              onRemove={() => onChange(removeOpmlFeed(doc, index))}
            />
          ))}
        </ol>
      )}
    </div>
  );
}

function OmplTitle({
  doc,
  onChange,
}: {
  doc: OpmlDoc;
  onChange: (patch: Partial<OpmlDoc>) => void;
}) {
  return (
    <FormField
      label="清单标题"
      required
      counter={`${doc.title.length}/${OPML_TITLE_MAX}`}
      hint="公开 OPML 的标题，必填。"
    >
      <Input
        value={doc.title}
        maxLength={OPML_TITLE_MAX}
        onChange={(event) => onChange({ title: event.target.value })}
        placeholder="我的 OPML"
        data-testid="field-opml-title"
      />
    </FormField>
  );
}

function OpmlIssues({ issues }: { issues: string[] }) {
  if (!issues.length) return null;
  return (
    <div
      role="alert"
      className="rounded-sm border border-warn/50 bg-warn-soft px-3 py-2 text-meta text-warn"
    >
      <div className="font-semibold">OPML 校验提示（保存时服务端会再次校验）</div>
      <ul className="mt-1 list-inside list-disc space-y-0.5">
        {issues.slice(0, 8).map((issue) => (
          <li key={issue}>{issue}</li>
        ))}
        {issues.length > 8 ? <li>另有 {issues.length - 8} 条…</li> : null}
      </ul>
    </div>
  );
}

function OpmlFeedRow({
  feed,
  index,
  total,
  onChange,
  onMove,
  onRemove,
}: {
  feed: OpmlFeed;
  index: number;
  total: number;
  onChange: (patch: Partial<OpmlFeed>) => void;
  onMove: (delta: number) => void;
  onRemove: () => void;
}) {
  return (
    <li className="rounded-sm border border-border-soft bg-surface p-3">
      <div className="flex flex-wrap items-center justify-between gap-1.5 pb-2">
        <span className="font-mono text-meta text-dim">#{index + 1}</span>
        <FeedRowActions index={index} total={total} onMove={onMove} onRemove={onRemove} />
      </div>
      <div className="grid grid-cols-1 gap-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
        <FeedRowFields feed={feed} index={index} onChange={onChange} />
      </div>
    </li>
  );
}

function FeedRowActions({
  index,
  total,
  onMove,
  onRemove,
}: {
  index: number;
  total: number;
  onMove: (delta: number) => void;
  onRemove: () => void;
}) {
  return (
    <div className="flex items-center gap-1">
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={`上移第 ${index + 1} 条`}
        disabled={index === 0}
        onClick={() => onMove(-1)}
      >
        <ArrowUp aria-hidden className="size-3.5" />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={`下移第 ${index + 1} 条`}
        disabled={index >= total - 1}
        onClick={() => onMove(1)}
      >
        <ArrowDown aria-hidden className="size-3.5" />
      </Button>
      <Button
        variant="danger-outline"
        size="icon-sm"
        aria-label={`删除第 ${index + 1} 条`}
        onClick={onRemove}
      >
        <Trash2 aria-hidden className="size-3.5" />
      </Button>
    </div>
  );
}

function FeedRowFields({
  feed,
  index,
  onChange,
}: {
  feed: OpmlFeed;
  index: number;
  onChange: (patch: Partial<OpmlFeed>) => void;
}) {
  return (
    <>
      <FormField label="标题" required>
        <Input
          value={feed.title}
          maxLength={OPML_TITLE_MAX}
          onChange={(event) => onChange({ title: event.target.value })}
          data-testid={`field-feed-title-${index}`}
        />
      </FormField>
      <FormField label="XML 地址" required hint="http(s)，不能包含用户名或密码。">
        <Input
          value={feed.xmlUrl}
          maxLength={OPML_URL_MAX}
          inputMode="url"
          spellCheck={false}
          onChange={(event) => onChange({ xmlUrl: event.target.value })}
          data-testid={`field-feed-url-${index}`}
        />
      </FormField>
      <FormField label="网页地址">
        <Input
          value={feed.htmlUrl || ''}
          maxLength={OPML_URL_MAX}
          inputMode="url"
          spellCheck={false}
          onChange={(event) => onChange({ htmlUrl: event.target.value })}
        />
      </FormField>
      <FormField label="分组">
        <Input
          value={feed.category || ''}
          maxLength={OPML_CATEGORY_MAX}
          onChange={(event) => onChange({ category: event.target.value })}
        />
      </FormField>
    </>
  );
}
