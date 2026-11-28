import type { UseFormReturn } from 'react-hook-form';
import { Input, NativeSelect } from '@/components/ui/input';
import { FormField } from '@/components/common/form-field';
import { RuleTypePicker, type CreateKind } from './new-resource-kind-picker';
import type { NewResourceValues } from './new-resource-schema';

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

function RuleShapeFields({ form }: { form: UseFormReturn<NewResourceValues> }) {
  return (
    <div className="grid grid-cols-2 gap-3">
      <FormField label="行为" hint="代理规则的分组方式">
        <NativeSelect
          {...form.register('behavior')}
          data-testid="field-behavior"
          aria-label="规则行为"
        >
          <option value="classical">classical</option>
          <option value="domain">domain</option>
          <option value="ipcidr">ipcidr</option>
        </NativeSelect>
      </FormField>
      <FormField label="输出格式" hint="规则文件内容格式">
        <NativeSelect
          {...form.register('format')}
          data-testid="field-format"
          aria-label="规则输出格式"
        >
          <option value="text">text</option>
          <option value="yaml">yaml</option>
        </NativeSelect>
      </FormField>
    </div>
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
      <div className="-mt-1 flex flex-col gap-0.5" data-testid="field-publishHint">
        <span className="text-label font-medium text-text">发布方式</span>
        <span className="break-all text-meta text-muted">
          资源只作为聚合来源；公开链接在聚合页创建后生成。
        </span>
      </div>
      {kind === 'rules' ? (
        <>
          <RuleTypePicker
            value={ruleType}
            onChange={(value) => {
              form.setValue('ruleType', value as NewResourceValues['ruleType'], {
                shouldValidate: true,
              });
              if (value !== 'proxy') {
                form.setValue('behavior', 'classical');
                form.setValue('format', 'text');
              }
            }}
          />
          {ruleType === 'proxy' ? <RuleShapeFields form={form} /> : null}
        </>
      ) : null}
      {showSource ? sourceUrlField({ form }) : null}
      <p className="rounded-sm border border-border-soft bg-surface-sunken px-2.5 py-2 text-meta text-muted">
        创建后会按当前类型填入示例模板并进入编辑器；OPML 创建后进入 OPML 编辑器。
      </p>
    </div>
  );
}
