/*
 * 模型抽屉 · 端点：两列（名称 + 单行 JSON）、内置预设全量、默认端点与数量/错误提示。
 * 端点可选：空数组=未配置，保存/网关/测试连接按模型类型默认端点；不提供 JSON 编辑器或独立 type 字段。
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/input';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import {
  AI_ENDPOINT_MAX,
  defaultEndpointValuesForType,
  endpointTypeShort,
} from '@/lib/ai-endpoints';
import { ModelEndpointRow } from './model-endpoint-row';
import type { ClusterEditor } from './use-cluster-editor';

function addEndpointReason(editor: ClusterEditor): string | undefined {
  const drawer = editor.drawer;
  if (drawer.canAddEndpoint) return undefined;
  const count = drawer.draft?.endpoints.length ?? 0;
  if (drawer.effectiveType !== 'chat' && count >= 1) return '非对话模型只能有 1 条端点。';
  if (count >= AI_ENDPOINT_MAX) return `对话模型最多 ${AI_ENDPOINT_MAX} 条端点。`;
  return '没有可添加的端点类型。';
}

function AddEndpointControl({ editor }: { editor: ClusterEditor }) {
  const drawer = editor.drawer;
  const options = drawer.addTypeOptions;
  const [picked, setPicked] = useState('');
  const current = options.find((option) => option.value === picked);
  const selected =
    current && !current.disabled
      ? current.value
      : (options.find((o) => !o.disabled)?.value ?? options[0]?.value ?? '');
  const selectedDisabled = options.find((option) => option.value === selected)?.disabled ?? true;
  return (
    <>
      <label className="flex min-w-0 flex-col gap-1 text-meta text-muted">
        <span className="sr-only">内置端点类型</span>
        <NativeSelect
          value={selected}
          disabled={!drawer.draft}
          aria-label="内置端点类型"
          data-testid="drawer-endpoint-add-type"
          onChange={(event) => setPicked(event.target.value)}
          className="min-w-0 sm:w-auto"
        >
          {options.map((option) => (
            <option
              key={option.value}
              value={option.value}
              disabled={option.disabled}
              title={option.reason}
            >
              {option.label}
            </option>
          ))}
        </NativeSelect>
      </label>
      <Button
        variant="secondary"
        size="sm"
        disabled={!drawer.canAddEndpoint || selectedDisabled}
        title={addEndpointReason(editor)}
        onClick={() => drawer.addEndpoint(selected)}
        data-testid="drawer-endpoint-add"
      >
        添加端点
      </Button>
    </>
  );
}

function ResetEndpointsButton({ editor }: { editor: ClusterEditor }) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const count = editor.drawer.draft?.endpoints.length ?? 0;
  return (
    <>
      <Button
        variant="secondary"
        size="sm"
        data-testid="drawer-endpoint-default"
        onClick={() => {
          if (count > 0) setConfirmOpen(true);
          else editor.drawer.resetEndpointsToDefault();
        }}
      >
        使用默认端点
      </Button>
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={`替换当前 ${count} 条端点？`}
        description="将以当前模型类型的默认端点替换列表。"
        confirmLabel="替换"
        cancelLabel="取消"
        onConfirm={() => {
          setConfirmOpen(false);
          editor.drawer.resetEndpointsToDefault();
        }}
      />
    </>
  );
}

function EndpointToolbar({ editor }: { editor: ClusterEditor }) {
  return (
    <div className="flex min-w-0 flex-wrap items-end gap-2">
      <AddEndpointControl editor={editor} />
      <ResetEndpointsButton editor={editor} />
    </div>
  );
}

function EndpointCount({ editor }: { editor: ClusterEditor }) {
  const drawer = editor.drawer;
  const count = drawer.draft?.endpoints.length ?? 0;
  if (!count) {
    return (
      <span role="status" className="font-mono text-meta text-muted">
        未配置 · 自动
      </span>
    );
  }
  const label = drawer.effectiveType === 'chat' ? `${count}/${AI_ENDPOINT_MAX}` : `${count} 条`;
  return (
    <span role="status" className="font-mono text-meta text-muted">
      {label}
    </span>
  );
}

function EndpointArrayErrors({ editor }: { editor: ClusterEditor }) {
  const messages = editor.drawer.errors.endpoints;
  if (!messages.length) return null;
  return (
    <ul role="alert" className="flex flex-col gap-0.5 text-meta text-danger">
      {messages.map((message) => (
        <li key={message} className="break-words">
          {message}
        </li>
      ))}
    </ul>
  );
}

function defaultEndpointHint(effectiveType: string, protocol: 'openai' | 'anthropic'): string {
  const defaults = defaultEndpointValuesForType(effectiveType, protocol);
  if (!defaults.length) return '未配置端点，保存后按模型类型使用默认端点。';
  const text = defaults
    .map((endpoint) => `${endpointTypeShort(endpoint.type)} ${endpoint.path}`)
    .join('、');
  return `未配置端点，将自动使用：${text}。`;
}

function EmptyEndpoints({ editor }: { editor: ClusterEditor }) {
  return (
    <div className="flex flex-col gap-1 rounded-sm border border-border-soft bg-surface-sunken p-2.5">
      <p role="status" className="text-meta text-muted">
        {defaultEndpointHint(editor.drawer.effectiveType, editor.values.protocol ?? 'anthropic')}
      </p>
      <div>
        <Button
          variant="secondary"
          size="sm"
          onClick={editor.drawer.resetEndpointsToDefault}
          data-testid="drawer-endpoint-empty-default"
        >
          使用默认端点
        </Button>
      </div>
    </div>
  );
}

function EndpointHelp() {
  return (
    <details className="text-meta text-muted">
      <summary className="cursor-pointer select-none">端点 JSON 说明</summary>
      <ul className="mt-1 flex flex-col gap-0.5">
        <li>只支持 path、method 与 type 三个键。</li>
        <li>path 以 / 开头；method 省略时按 POST 处理。</li>
        <li>type 省略时按路径识别；自定义路径需在 JSON 中补充 type。</li>
      </ul>
    </details>
  );
}

function EndpointRows({ editor }: { editor: ClusterEditor }) {
  const drawer = editor.drawer;
  const endpoints = drawer.draft?.endpoints ?? [];
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="hidden min-w-0 gap-2 px-2.5 text-meta text-muted sm:grid sm:grid-cols-[minmax(0,13rem)_minmax(0,1fr)_auto]">
        <span>名称</span>
        <span>JSON</span>
        <span className="w-10" aria-hidden />
      </div>
      <ul aria-label="端点列表" className="flex min-w-0 flex-col gap-2">
        {endpoints.map((endpoint, index) => (
          <ModelEndpointRow
            key={index}
            editor={editor}
            index={index}
            name={String(endpoint.name ?? '')}
            jsonText={drawer.endpointTexts[index] ?? ''}
            nameError={drawer.errors.endpointFields[index]?.name}
            jsonError={drawer.errors.endpointFields[index]?.json}
          />
        ))}
      </ul>
    </div>
  );
}

export function ModelEndpointList({ editor }: { editor: ClusterEditor }) {
  const drawer = editor.drawer;
  if (!drawer.draft) return null;
  const empty = drawer.draft.endpoints.length === 0;
  return (
    <section
      id="drawer-endpoints"
      data-testid="drawer-endpoint-list"
      aria-label="端点"
      tabIndex={-1}
      className="flex min-w-0 flex-col gap-3 border-b border-border-soft pb-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-label font-semibold text-text-soft">端点</h3>
        <EndpointCount editor={editor} />
      </div>
      <EndpointToolbar editor={editor} />
      {empty ? <EmptyEndpoints editor={editor} /> : <EndpointRows editor={editor} />}
      <EndpointArrayErrors editor={editor} />
      <EndpointHelp />
    </section>
  );
}
