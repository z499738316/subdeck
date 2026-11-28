/*
 * 模型映射扁平行：列 1 原始 Input（行内即时写表单），列 2 替换 Select + 删除。
 * 替换 Select 的值是模型行索引；源行最后 1 个映射禁用选择/删除；
 * data-model-index/data-mapping-index 供服务端错误与卡片跳转定位。
 */
import { Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input, NativeSelect } from '@/components/ui/input';
import type { AiModelRowValues } from '../ai-model/schema';
import { modelOptionLabel } from './mapping-options';
import type { FlatMappingRow } from './mapping-table';
import type { ClusterEditor } from './use-cluster-editor';

export interface MoveHint {
  key: string;
  message: string;
}

interface RowProps {
  editor: ClusterEditor;
  row: FlatMappingRow;
  flatIndex: number;
  models: AiModelRowValues[];
  duplicates: Set<string>;
  canMove: boolean;
  message?: string;
  suggestion?: string;
  moveHint: MoveHint | null;
  onMoveHint: (hint: MoveHint | null) => void;
}

function moveTo(
  editor: ClusterEditor,
  row: FlatMappingRow,
  models: AiModelRowValues[],
  targetIndex: number,
  onMoveHint: (hint: MoveHint | null) => void,
): void {
  const target = models[targetIndex];
  if (!target || targetIndex === row.modelIndex) return;
  const name = String(row.original ?? '').trim();
  if (!name) {
    onMoveHint({ key: row.key, message: '原始模型不能为空，无法移动。' });
    return;
  }
  if ((target.mappings ?? []).some((item) => String(item ?? '').trim() === name)) {
    onMoveHint({ key: row.key, message: `替换模型已有同名原始模型「${name}」，未移动。` });
    return;
  }
  onMoveHint(null);
  editor.moveMapping(row.modelIndex, row.mappingIndex, targetIndex);
}

function MappingOriginalCell({
  editor,
  row,
  flatIndex,
  message,
  suggestion,
}: Pick<RowProps, 'editor' | 'row' | 'flatIndex' | 'message' | 'suggestion'>) {
  const errorId = `mapping-error-${flatIndex}`;
  return (
    <td className="min-w-0 py-2 align-top max-md:block max-md:w-full max-md:p-0 md:pr-3">
      <Input
        data-testid={`mapping-original-${flatIndex}`}
        value={String(row.original ?? '')}
        spellCheck={false}
        placeholder="原始模型"
        aria-label={`第 ${flatIndex + 1} 行原始模型`}
        aria-invalid={message ? true : undefined}
        aria-describedby={message ? errorId : undefined}
        onChange={(event) =>
          editor.setMappingValue(row.modelIndex, row.mappingIndex, event.target.value)
        }
      />
      {message ? (
        <div
          id={errorId}
          data-testid={`mapping-error-${flatIndex}`}
          className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1"
        >
          <p role="alert" className="text-meta text-danger">
            {message}
          </p>
          {suggestion ? (
            <Button
              variant="ghost"
              size="sm"
              data-testid={`mapping-suggest-${flatIndex}`}
              onClick={() => editor.setMappingValue(row.modelIndex, row.mappingIndex, suggestion)}
            >
              使用 {suggestion}
            </Button>
          ) : null}
        </div>
      ) : null}
    </td>
  );
}

function ReplacementSelect({
  editor,
  row,
  flatIndex,
  models,
  duplicates,
  canMove,
  moveHint,
  onMoveHint,
  reasonId,
}: Pick<
  RowProps,
  'editor' | 'row' | 'flatIndex' | 'models' | 'duplicates' | 'canMove' | 'moveHint' | 'onMoveHint'
> & { reasonId: string }) {
  const rowHint = moveHint?.key === row.key ? moveHint : null;
  const describedBy =
    [rowHint ? `mapping-move-error-${flatIndex}` : null, canMove ? null : reasonId]
      .filter(Boolean)
      .join(' ') || undefined;
  return (
    <NativeSelect
      data-testid={`mapping-replacement-${flatIndex}`}
      className="min-w-0 flex-1"
      value={String(row.replacementIndex)}
      disabled={!canMove}
      title={canMove ? undefined : '该模型至少保留 1 个对外名。'}
      aria-label={`第 ${flatIndex + 1} 行替换模型`}
      aria-invalid={rowHint ? true : undefined}
      aria-describedby={describedBy}
      onChange={(event) => moveTo(editor, row, models, Number(event.target.value), onMoveHint)}
    >
      {models.map((_, index) => (
        <option key={index} value={String(index)}>
          {modelOptionLabel(models, index, editor.resourceType, duplicates)}
        </option>
      ))}
    </NativeSelect>
  );
}

function RemoveMappingButton({
  editor,
  row,
  flatIndex,
  canMove,
  reasonId,
}: Pick<RowProps, 'editor' | 'row' | 'flatIndex' | 'canMove'> & { reasonId: string }) {
  const name = String(row.original ?? '').trim() || `第 ${flatIndex + 1} 行`;
  return (
    <Button
      variant="ghost"
      size="icon-lg"
      className="size-10 shrink-0"
      data-testid={`mapping-remove-${flatIndex}`}
      disabled={!canMove}
      title={canMove ? undefined : '该模型至少保留 1 个对外名。'}
      aria-label={`删除原始模型 ${name}`}
      aria-describedby={canMove ? undefined : reasonId}
      onClick={() => editor.removeMapping(row.modelIndex, row.mappingIndex)}
    >
      <Trash2 aria-hidden className="size-3.5" />
    </Button>
  );
}

function MappingReplacementCell(props: RowProps) {
  const { row, flatIndex, canMove, moveHint } = props;
  const reasonId = `mapping-last-reason-${flatIndex}`;
  const rowHint = moveHint?.key === row.key ? moveHint : null;
  return (
    <td className="min-w-0 py-2 align-top max-md:mt-2 max-md:block max-md:w-full max-md:p-0">
      <div className="flex min-w-0 items-center gap-2">
        <ReplacementSelect {...props} reasonId={reasonId} />
        <RemoveMappingButton
          editor={props.editor}
          row={row}
          flatIndex={flatIndex}
          canMove={canMove}
          reasonId={reasonId}
        />
      </div>
      {canMove ? null : (
        <span id={reasonId} className="sr-only">
          该模型至少保留 1 个对外名。
        </span>
      )}
      {rowHint ? (
        <p
          id={`mapping-move-error-${flatIndex}`}
          data-testid={`mapping-move-error-${flatIndex}`}
          role="alert"
          className="mt-1 text-meta text-danger"
        >
          {rowHint.message}
        </p>
      ) : null}
    </td>
  );
}

export function MappingRow(props: RowProps) {
  return (
    <tr
      data-testid={`mapping-row-${props.flatIndex}`}
      data-model-index={props.row.modelIndex}
      data-mapping-index={props.row.mappingIndex}
      className="max-md:mb-3 max-md:block max-md:rounded-sm max-md:border max-md:border-border-soft max-md:bg-surface-sunken max-md:p-2.5 md:border-b md:border-border-soft"
    >
      <MappingOriginalCell {...props} />
      <MappingReplacementCell {...props} />
    </tr>
  );
}
