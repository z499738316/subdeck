import type { UseFormReturn } from 'react-hook-form';
import { FormField } from '@/components/common/form-field';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import type { SettingsResponse } from '@/lib/contracts/generated';
import {
  publicPreview,
  publicSourceLabel,
  publicWarnings,
  type PublicBaseValues,
} from './public-base-model';

export function PublicBaseFields({
  form,
  typed,
  data,
}: {
  form: UseFormReturn<PublicBaseValues>;
  typed: string;
  data: SettingsResponse;
}) {
  const preview = publicPreview(typed.trim() || data.data.publicBase.baseUrl);
  const warnings = publicWarnings(data);
  return (
    <>
      <FormField
        label="对外地址"
        htmlFor="public-base-url"
        hint="留空表示自动使用当前访问地址；仅支持 http(s)，不能带账号密码、查询参数或锚点。"
        error={form.formState.errors.publicBaseUrl?.message}
      >
        <Input
          id="public-base-url"
          data-testid="field-public-base-url"
          placeholder="https://subdeck.example.com"
          autoComplete="off"
          spellCheck={false}
          {...form.register('publicBaseUrl')}
        />
      </FormField>
      <div className="flex flex-col gap-1 rounded-sm border border-border-soft bg-surface-sunken px-3 py-2">
        <div className="flex flex-wrap items-center gap-2 text-meta text-muted">
          <span>当前解析</span>
          <Badge tone={typed.trim() ? 'accent' : 'neutral'}>
            {publicSourceLabel(typed.trim() ? 'configured' : data.data.publicBase.urlSource)}
          </Badge>
        </div>
        <code className="sd-scroll-x block font-mono text-meta text-text-soft">
          MCP：{preview.mcp}
        </code>
        <code className="sd-scroll-x block font-mono text-meta text-text-soft">
          订阅示例：{preview.subscription}
        </code>
      </div>
      {warnings.length ? (
        <div role="status" className="rounded-sm border border-warn/40 bg-warn-soft px-3 py-2">
          {warnings.map((warning) => (
            <p key={warning} className="text-meta text-warn">
              {warning}
            </p>
          ))}
        </div>
      ) : null}
    </>
  );
}
