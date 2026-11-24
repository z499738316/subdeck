import type { UseFormReturn } from 'react-hook-form';
import { Input } from '@/components/ui/input';
import { FormField } from '@/components/common/form-field';
import { NewResourceAiFields } from './new-resource-ai-fields';
import { RuleTypePicker, type CreateKind } from './new-resource-kind-picker';
import type { NewResourceValues } from './new-resource-schema';
import { publicPathHint } from './slug-preview';

function sourceUrlField({ form }: { form: UseFormReturn<NewResourceValues> }) {
  return (
    <FormField
      label="第三方链接（可选）"
      error={form.formState.errors.sourceUrl?.message}
      hint="填写后创建时从链接拉取内容；也可以留空，创建后在编辑器中编写。"
    >
      <Input
        {...form.register('sourceUrl')}
        data-testid="field-sourceUrl"
        type="url"
        autoComplete="off"
        spellCheck={false}
        placeholder="https://example.com/config.json"
      />
    </FormField>
  );
}

export function NewResourceFields({
  form,
  kind,
}: {
  form: UseFormReturn<NewResourceValues>;
  kind: CreateKind;
}) {
  const name = form.watch('name');
  const ruleType = form.watch('ruleType');
  const showSource = kind !== 'opml' && kind !== 'ai_model';
  return (
    <div className="flex flex-col gap-3">
      <FormField
        label="名称"
        required
        counter={`${Array.from(name).length}/80`}
        error={form.formState.errors.name?.message}
      >
        <Input
          {...form.register('name')}
          data-testid="field-name"
          maxLength={80}
          // eslint-disable-next-line jsx-a11y/no-autofocus -- 有意的初始焦点：新建资源打开即聚焦名称；Radix Dialog 默认聚焦首个可 Tab 元素（资源类型按钮），移除会把焦点移到类型按钮并改变原有输入路径。AC-14 已登记。
          autoFocus
          autoComplete="off"
          placeholder="例如：私人代理规则"
        />
      </FormField>
      <div className="-mt-1 flex flex-col gap-0.5" data-testid="field-slugPreview">
        <span className="text-label font-medium text-text">公开地址</span>
        <span className="break-all text-meta text-muted">{publicPathHint(kind, ruleType)}</span>
      </div>
      {kind === 'rules' ? (
        <RuleTypePicker
          value={ruleType}
          onChange={(value) =>
            form.setValue('ruleType', value as NewResourceValues['ruleType'], {
              shouldValidate: true,
            })
          }
        />
      ) : null}
      {showSource ? sourceUrlField({ form }) : null}
      {kind === 'ai_model' ? (
        <NewResourceAiFields form={form} />
      ) : (
        <p className="rounded-sm border border-border-soft bg-surface-sunken px-2.5 py-2 text-meta text-muted">
          创建后会按所选类型填入示例模板并进入编辑器；订阅清单创建后进入 OPML 编辑器。
        </p>
      )}
    </div>
  );
}
