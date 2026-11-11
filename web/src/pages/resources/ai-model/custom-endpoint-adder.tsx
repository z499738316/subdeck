import { useState } from 'react';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input, NativeSelect } from '@/components/ui/input';
import { FormField } from '@/components/common/form-field';
import {
  ENDPOINT_MAX,
  ENDPOINT_PATH_MAX,
  ENDPOINT_TYPE_MAX,
  modelTypeAllowsMultiple,
} from './constants';
import type { AiModelEditor } from './use-ai-model-editor';

interface EndpointDraft {
  type: string;
  path: string;
  method: 'POST' | 'GET';
}

function validateDraft(draft: EndpointDraft, existing: string[]): string | null {
  const type = draft.type.trim();
  const path = draft.path.trim();
  if (!type) return '端点类型不能为空';
  if (type.length > ENDPOINT_TYPE_MAX) return `端点类型不能超过 ${ENDPOINT_TYPE_MAX} 个字符`;
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(type)) {
    return '端点类型只能包含字母、数字、点、下划线、冒号与连字符';
  }
  if (type.toLowerCase() === 'volc-tts') return 'volc-tts 已停用，请用 audio-speech + TTS 供应商';
  if (existing.some((item) => item.toLowerCase() === type.toLowerCase())) return '端点类型重复';
  if (!path.startsWith('/')) return '端点路径必须以 / 开头';
  if (path.length > ENDPOINT_PATH_MAX) return `端点路径不能超过 ${ENDPOINT_PATH_MAX} 个字符`;
  if (/[\p{Cc}\s]/u.test(path)) return '端点路径不能包含空白或控制字符';
  if (/[?#\\]/.test(path)) return '端点路径不能包含查询串、锚点或反斜杠';
  if (path.split('/').some((segment) => segment === '..')) return '端点路径不能包含 ..';
  return null;
}

function EndpointDraftFields({
  draft,
  setDraft,
  disabled,
  onAdd,
}: {
  draft: EndpointDraft;
  setDraft: (draft: EndpointDraft) => void;
  disabled: boolean;
  onAdd: () => void;
}) {
  return (
    <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-[1fr_1fr_110px_auto]">
      <FormField label="类型标识">
        <Input
          value={draft.type}
          spellCheck={false}
          placeholder="例如 my-provider-chat"
          disabled={disabled}
          onChange={(event) => setDraft({ ...draft, type: event.target.value })}
        />
      </FormField>
      <FormField label="路径">
        <Input
          value={draft.path}
          spellCheck={false}
          placeholder="/v1/chat/completions"
          disabled={disabled}
          onChange={(event) => setDraft({ ...draft, path: event.target.value })}
        />
      </FormField>
      <FormField label="方法">
        <NativeSelect
          value={draft.method}
          disabled={disabled}
          onChange={(event) =>
            setDraft({ ...draft, method: event.target.value === 'GET' ? 'GET' : 'POST' })
          }
        >
          <option value="POST">POST</option>
          <option value="GET">GET</option>
        </NativeSelect>
      </FormField>
      <div className="flex items-end">
        <Button variant="secondary" size="sm" disabled={disabled} onClick={onAdd}>
          <Plus aria-hidden className="size-3.5" />
          添加
        </Button>
      </div>
    </div>
  );
}

export function CustomEndpointAdder({ editor }: { editor: AiModelEditor }) {
  const [draft, setDraft] = useState<EndpointDraft>({ type: '', path: '', method: 'POST' });
  const [error, setError] = useState<string | null>(null);
  const { values } = editor;
  const full = values.endpoints.length >= ENDPOINT_MAX;
  const locked = !modelTypeAllowsMultiple(values.modelType);
  const disabledReason = full
    ? `最多 ${ENDPOINT_MAX} 个端点，请先删除一个`
    : locked
      ? '非对话类型只允许 1 个端点，请直接修改现有端点'
      : undefined;

  const add = () => {
    const message = validateDraft(
      draft,
      values.endpoints.map((endpoint) => endpoint.type),
    );
    if (message) {
      setError(message);
      return;
    }
    editor.form.setValue(
      'endpoints',
      [
        ...values.endpoints,
        { type: draft.type.trim(), path: draft.path.trim(), method: draft.method },
      ],
      { shouldDirty: true, shouldValidate: true },
    );
    setDraft({ type: '', path: '', method: 'POST' });
    setError(null);
  };

  return (
    <details className="rounded-sm border border-border-soft bg-surface-sunken p-3">
      <summary
        className="cursor-pointer text-label font-medium text-text-soft"
        title={disabledReason}
      >
        添加自定义端点（4 个内置 + 自定义，共最多 {ENDPOINT_MAX} 个）
      </summary>
      <EndpointDraftFields
        draft={draft}
        setDraft={setDraft}
        disabled={Boolean(disabledReason)}
        onAdd={add}
      />
      {disabledReason ? <p className="mt-1 text-meta text-warn">{disabledReason}</p> : null}
      {error ? (
        <p role="alert" className="mt-1 text-meta text-danger">
          {error}
        </p>
      ) : null}
    </details>
  );
}
