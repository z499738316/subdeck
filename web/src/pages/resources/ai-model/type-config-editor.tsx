import { Controller } from 'react-hook-form';
import { CodeEditor } from '@/components/common/code-editor';
import { FormField } from '@/components/common/form-field';
import { parseTypeConfigText } from './constants';
import type { AiModelEditor } from './use-ai-model-editor';

export function TypeConfigEditor({ editor }: { editor: AiModelEditor }) {
  const error = editor.form.formState.errors.typeConfigText?.message;
  return (
    <details
      className="rounded-sm border border-border-soft bg-surface-sunken p-3"
      data-testid="type-config-editor"
    >
      <summary className="cursor-pointer text-label font-medium text-text-soft">
        高级：类型专属配置 JSON
      </summary>
      <p className="mt-1 text-meta text-muted">
        typeConfig 会原样提交给后端；非 TTS 类型可在此追加协议专属字段。JSON 必须是对象。
      </p>
      <div className="mt-2" data-testid="editor-codemirror">
        <FormField label="typeConfig JSON" error={error}>
          <Controller
            control={editor.form.control}
            name="typeConfigText"
            render={({ field }) => (
              <CodeEditor
                language="json"
                value={field.value}
                onChange={field.onChange}
                onSave={editor.submit}
                height={220}
                ariaLabel="类型专属配置 JSON"
              />
            )}
          />
        </FormField>
      </div>
      {parseTypeConfigText(editor.values.typeConfigText).ok ? (
        <p className="mt-1 text-meta text-success">JSON 可解析</p>
      ) : null}
    </details>
  );
}
