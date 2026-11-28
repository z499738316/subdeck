/*
 * 模型卡片：上游模型名、类型、对外名数量/预览、端点数、价格（本行/未计费）、启用、测试连接、操作、行错误。
 * 整卡点击（非交互区）打开抽屉；键盘入口是「编辑模型」按钮；点「测试连接」不打开抽屉。
 */
import type { FieldPath } from 'react-hook-form';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';
import type { AiModelFormValues } from '../ai-model/schema';
import type { ClusterRowView } from './row-view';
import {
  ModelEndpointButton,
  ModelMappingCountButton,
  ModelMoreMenu,
  ModelRowErrorBlock,
  ModelTypeBadge,
} from './model-row-parts';
import { modelTestDisabledReason } from './model-test-state';
import type { ClusterEditor } from './use-cluster-editor';

const VIDEO_TEST_NOTE = '视频不支持测试，用 /v1/videos 创建任务验证。';

function EnabledSwitch({ editor, row }: { editor: ClusterEditor; row: ClusterRowView }) {
  return (
    <Switch
      checked={row.enabled}
      onCheckedChange={(value) =>
        editor.form.setValue(`models.${row.index}.enabled` as FieldPath<AiModelFormValues>, value, {
          shouldDirty: true,
          shouldValidate: true,
        })
      }
      aria-label={`启用模型 ${row.modelLabel}`}
      data-testid={`model-enabled-${row.index}`}
    />
  );
}

function CardTop({ editor, row }: { editor: ClusterEditor; row: ClusterRowView }) {
  return (
    <div className="flex min-w-0 items-start justify-between gap-2">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span
          data-testid={`model-upstream-${row.index}`}
          className={cn(
            'min-w-0 truncate text-title-sm font-semibold',
            row.enabled ? 'text-text' : 'text-muted',
          )}
          title={row.modelLabel}
        >
          {row.modelLabel}
        </span>
      </div>
      <EnabledSwitch editor={editor} row={row} />
    </div>
  );
}

function CardMeta({ editor, row }: { editor: ClusterEditor; row: ClusterRowView }) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
      <ModelTypeBadge view={row} />
      <ModelMappingCountButton editor={editor} view={row} />
    </div>
  );
}

function MappingPreview({ row }: { row: ClusterRowView }) {
  return (
    <p
      data-testid={`model-mappings-${row.index}`}
      className={cn('min-w-0 truncate text-meta', row.mappingCount ? 'text-muted' : 'text-warn')}
      title={row.mappingTitle}
    >
      {row.mappingPreview}
    </p>
  );
}

function PriceRow({ row }: { row: ClusterRowView }) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-meta">
      <span data-testid={`model-price-source-${row.index}`} className="shrink-0 text-text-soft">
        价格 {row.pricingLabel}
      </span>
      <span
        data-testid={`model-price-${row.index}`}
        className={cn(
          'min-w-0 flex-1 truncate',
          row.pricingSource !== 'row' && 'hidden',
          row.pricingAllZero ? 'text-warn' : 'text-muted',
        )}
        title={row.pricingSummary}
      >
        {row.pricingSource === 'row' ? `· ${row.pricingSummary}` : null}
      </span>
    </div>
  );
}

/** 视频类型在卡片内给一行可见说明；测试按钮仍禁用并带 title/aria-describedby。 */
function testNoteFor(row: ClusterRowView): string | null {
  return row.effectiveType === 'video' ? VIDEO_TEST_NOTE : null;
}

function CardActions({
  editor,
  row,
  total,
  onDeleteModel,
}: {
  editor: ClusterEditor;
  row: ClusterRowView;
  total: number;
  onDeleteModel: (index: number) => void;
}) {
  const testingThis = editor.test.testing && editor.test.targetIndex === row.index;
  const reason = testingThis ? undefined : modelTestDisabledReason(editor, row);
  const reasonId = reason ? `model-test-reason-${row.index}` : undefined;
  return (
    <div className="mt-auto flex min-w-0 items-center gap-2">
      <Button
        variant="secondary"
        size="sm"
        aria-haspopup="dialog"
        aria-label={`测试连接 ${row.modelLabel}`}
        data-testid={`model-test-${row.index}`}
        className="min-w-0 flex-1"
        disabled={Boolean(reason)}
        title={reason}
        aria-describedby={reasonId}
        loading={testingThis}
        loadingLabel="测试中…"
        onClick={() => editor.test.run(row.index)}
      >
        测试连接
      </Button>
      {reason ? (
        <span id={reasonId} className="sr-only">
          {reason}
        </span>
      ) : null}
      <Button
        variant="secondary"
        size="sm"
        aria-haspopup="dialog"
        aria-label={`编辑模型 ${row.modelLabel}`}
        data-testid={`model-edit-${row.index}`}
        className="min-w-0 flex-1"
        onClick={() => editor.drawer.open({ index: row.index, mode: 'edit' })}
      >
        编辑模型
      </Button>
      <ModelMoreMenu editor={editor} view={row} total={total} onDeleteModel={onDeleteModel} />
    </div>
  );
}

export function ModelCard({
  editor,
  row,
  total,
  onDeleteModel,
}: {
  editor: ClusterEditor;
  row: ClusterRowView;
  total: number;
  onDeleteModel: (index: number) => void;
}) {
  const errorId = row.errorCount ? `model-card-${row.index}-errors` : undefined;
  const note = testNoteFor(row);
  const openBasic = () =>
    editor.drawer.open({ index: row.index, mode: 'edit', section: 'basic', field: 'model' });
  return (
    <li
      data-row-index={row.index}
      data-testid={`model-card-${row.index}`}
      aria-label={`模型 ${row.index + 1}：${row.modelLabel}`}
      className={cn(
        'flex min-w-0 flex-col gap-2 rounded-sm border p-3',
        row.enabled ? 'border-border-soft bg-surface-sunken' : 'border-border bg-surface',
      )}
    >
      <CardTop editor={editor} row={row} />
      <CardMeta editor={editor} row={row} />
      <MappingPreview row={row} />
      <ModelEndpointButton
        editor={editor}
        view={row}
        describedBy={errorId}
        className="max-lg:justify-start"
      />
      {note ? <p className="min-w-0 text-meta text-warn">{note}</p> : null}
      <PriceRow row={row} />
      <ModelRowErrorBlock view={row} id={errorId ?? ''} onFix={openBasic} />
      <CardActions editor={editor} row={row} total={total} onDeleteModel={onDeleteModel} />
    </li>
  );
}
