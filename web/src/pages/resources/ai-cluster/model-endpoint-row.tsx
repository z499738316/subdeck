/*
 * 模型抽屉 · 端点行：名称 Input + 单行 JSON Input + 40×40 删除。
 * JSON 只有一行（输入框内部横向滚动），不提供结构表单或独立 type 输入。
 */
import { Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { ClusterEditor } from './use-cluster-editor';

interface EndpointRowProps {
  editor: ClusterEditor;
  index: number;
  name: string;
  jsonText: string;
  nameError?: string;
  jsonError?: string;
}

interface RowContext {
  editor: ClusterEditor;
  index: number;
  rowNumber: number;
}

function EndpointNameField({
  editor,
  index,
  rowNumber,
  name,
  nameError,
}: RowContext & { name: string; nameError?: string }) {
  return (
    <div className="min-w-0">
      <span className="sr-only">第 {rowNumber} 条端点</span>
      <Input
        value={name}
        spellCheck={false}
        maxLength={200}
        placeholder="chat-main"
        aria-label={`第 ${rowNumber} 条端点名称`}
        aria-invalid={Boolean(nameError)}
        data-testid={`drawer-endpoint-name-${index}`}
        onChange={(event) => editor.drawer.updateEndpoint(index, { name: event.target.value })}
      />
      {nameError ? (
        <p role="alert" className="mt-1 text-meta text-danger">
          {nameError}
        </p>
      ) : null}
    </div>
  );
}

function EndpointJsonField({
  editor,
  index,
  rowNumber,
  jsonText,
  jsonError,
}: RowContext & { jsonText: string; jsonError?: string }) {
  const jsonErrorId = `drawer-endpoint-error-${index}`;
  return (
    <div className="min-w-0">
      <Input
        value={jsonText}
        spellCheck={false}
        placeholder='{"path":"/v1/messages"}'
        aria-label={`第 ${rowNumber} 条端点 JSON`}
        aria-invalid={Boolean(jsonError)}
        aria-describedby={jsonError ? jsonErrorId : undefined}
        data-testid={`drawer-endpoint-json-${index}`}
        onChange={(event) => editor.drawer.setEndpointJson(index, event.target.value)}
        className="font-mono"
      />
      {jsonError ? (
        <p
          id={jsonErrorId}
          role="alert"
          data-testid={`drawer-endpoint-error-${index}`}
          className="mt-1 text-meta text-danger"
        >
          {jsonError}
        </p>
      ) : null}
    </div>
  );
}

function EndpointRemoveButton({ editor, index, rowNumber, name }: RowContext & { name: string }) {
  return (
    <div className="flex min-w-0 justify-end sm:justify-start">
      <Button
        variant="ghost"
        size="icon-lg"
        title="删除后该模型按类型默认端点运行。"
        aria-label={`删除端点 ${name.trim() || `第 ${rowNumber} 条`}`}
        data-testid={`drawer-endpoint-remove-${index}`}
        onClick={() => editor.drawer.removeEndpoint(index)}
      >
        <Trash2 aria-hidden className="size-4" />
      </Button>
    </div>
  );
}

export function ModelEndpointRow({
  editor,
  index,
  name,
  jsonText,
  nameError,
  jsonError,
}: EndpointRowProps) {
  const rowNumber = index + 1;
  return (
    <li
      data-testid={`drawer-endpoint-row-${index}`}
      className="grid min-h-12 min-w-0 grid-cols-1 gap-2 rounded-sm border border-border-soft bg-surface-sunken p-2.5 sm:grid-cols-[minmax(0,13rem)_minmax(0,1fr)_auto] sm:items-start"
    >
      <EndpointNameField
        editor={editor}
        index={index}
        rowNumber={rowNumber}
        name={name}
        nameError={nameError}
      />
      <EndpointJsonField
        editor={editor}
        index={index}
        rowNumber={rowNumber}
        jsonText={jsonText}
        jsonError={jsonError}
      />
      <EndpointRemoveButton editor={editor} index={index} rowNumber={rowNumber} name={name} />
    </li>
  );
}
