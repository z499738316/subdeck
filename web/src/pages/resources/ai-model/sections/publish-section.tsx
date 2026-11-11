import { Controller } from 'react-hook-form';
import { Input, Textarea } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { CopyButton } from '@/components/common/copy-button';
import { FormField } from '@/components/common/form-field';
import { SectionPanel } from '@/components/common/section-panel';
import { DESCRIPTION_MAX, NAME_MAX } from '../constants';
import type { AiModelEditor } from '../use-ai-model-editor';

function PublishIdentity({ editor }: { editor: AiModelEditor }) {
  const { form, values } = editor;
  const errors = form.formState.errors;
  return (
    <div className="flex flex-col gap-3">
      <FormField
        label="名称"
        required
        error={errors.name?.message}
        counter={`${values.name.length}/${NAME_MAX}`}
      >
        <Input {...form.register('name')} data-testid="field-name" maxLength={NAME_MAX} />
      </FormField>
      <FormField
        label="描述"
        error={errors.description?.message}
        counter={`${values.description.length}/${DESCRIPTION_MAX}`}
        hint="可选，说明模型用途、限制或上游说明"
      >
        <Textarea
          {...form.register('description')}
          data-testid="field-description"
          rows={3}
          maxLength={DESCRIPTION_MAX}
        />
      </FormField>
    </div>
  );
}

function PublishToggle({ editor }: { editor: AiModelEditor }) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-sm border border-border-soft bg-surface-sunken p-2.5">
      <div>
        <Label htmlFor="field-enabled" className="text-label font-medium text-text-soft">
          启用该 AI 模型
        </Label>
        <p className="mt-0.5 text-meta text-muted">
          停用后网关不再向该模型转发请求，配置与历史保留。
        </p>
      </div>
      <Controller
        control={editor.form.control}
        name="enabled"
        render={({ field }) => (
          <Switch
            id="field-enabled"
            checked={field.value}
            onCheckedChange={field.onChange}
            data-testid="field-enabled"
          />
        )}
      />
    </div>
  );
}

export function PublishSection({ editor }: { editor: AiModelEditor }) {
  const path = editor.resource.publicPath;
  return (
    <div className="flex flex-col gap-4">
      <SectionPanel title="发布与说明" data-testid="section-publish">
        <div className="flex flex-col gap-3">
          <PublishIdentity editor={editor} />
          <PublishToggle editor={editor} />
        </div>
      </SectionPanel>
      <SectionPanel title="公开地址" meta="只读 · 管理端 URL 不含 token">
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <code className="min-w-0 break-words rounded-xs border border-border-soft bg-surface-sunken px-2 py-1 font-mono text-meta text-text-soft">
              {path || '尚未生成公开地址'}
            </code>
            <CopyButton value={path} label="复制公开地址" objectLabel="公开地址" />
          </div>
          <ul className="list-disc space-y-1 pl-5 text-meta text-muted">
            <li>已保存的 API Key 不会回显；默认不显示上游 Key。</li>
            <li>默认阻断私网地址；确需内网模型时在上游连接中显式开启。</li>
            <li>上游 429/5xx 会进入冷却，网关按密钥池策略轮换或停用。</li>
          </ul>
        </div>
      </SectionPanel>
    </div>
  );
}
