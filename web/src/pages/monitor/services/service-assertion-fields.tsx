import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/common/form-field';
import { Input, NativeSelect } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import {
  assertionCountOf,
  hasAssertions,
  type AssertionFormErrors,
  type AssertionFormValues,
} from './service-assertion-model';

type Update = (values: AssertionFormValues) => void;

function AssertionSectionHeader({
  count,
  expanded,
  onToggle,
}: {
  count: number;
  expanded: boolean;
  onToggle: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="min-w-0">
        <h4 id="monitor-assertions-title" className="text-label font-semibold text-text">
          响应断言
        </h4>
        <p className="text-hint text-dim">{count > 0 ? `${count} 项` : '未配置'}</p>
      </div>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-expanded={expanded}
        aria-controls="monitor-assertions-body"
        onClick={onToggle}
        data-testid="action-toggle-assertions"
      >
        {expanded ? '收起' : '配置断言'}
        <ChevronDown
          aria-hidden
          className={cn('size-4 transition-transform', expanded && 'rotate-180')}
        />
      </Button>
    </div>
  );
}

function HeaderAndTimeFields({
  values,
  errors,
  update,
}: {
  values: AssertionFormValues;
  errors: AssertionFormErrors;
  update: Update;
}) {
  return (
    <>
      <FormField
        label="响应时间上限"
        htmlFor="assertion-max-ms"
        hint="取响应头到达时间。"
        error={errors.maxResponseMs}
      >
        <div className="flex items-center gap-2">
          <Input
            id="assertion-max-ms"
            inputMode="numeric"
            value={values.maxResponseMs}
            onChange={(event) => update({ ...values, maxResponseMs: event.target.value })}
            data-testid="field-assertion-max-ms"
          />
          <span className="text-meta text-muted">ms</span>
        </div>
      </FormField>
      <div className="grid grid-cols-2 gap-3">
        <FormField label="响应头名称" htmlFor="assertion-header-name" error={errors.headerName}>
          <Input
            id="assertion-header-name"
            value={values.headerName}
            onChange={(event) => update({ ...values, headerName: event.target.value })}
            data-testid="field-assertion-header-name"
          />
        </FormField>
        <FormField
          label="值"
          htmlFor="assertion-header-value"
          hint="留空只要求存在。"
          error={errors.headerValue}
        >
          <Input
            id="assertion-header-value"
            value={values.headerValue}
            onChange={(event) => update({ ...values, headerValue: event.target.value })}
            data-testid="field-assertion-header-value"
          />
        </FormField>
      </div>
    </>
  );
}

function KeywordFields({
  values,
  errors,
  update,
}: {
  values: AssertionFormValues;
  errors: AssertionFormErrors;
  update: Update;
}) {
  return (
    <>
      <FormField
        label="响应体包含"
        htmlFor="assertion-body-contains"
        hint="区分大小写。"
        error={errors.bodyContains}
      >
        <Input
          id="assertion-body-contains"
          value={values.bodyContains}
          onChange={(event) => update({ ...values, bodyContains: event.target.value })}
          data-testid="field-assertion-body-contains"
        />
      </FormField>
      <FormField
        label="响应体不包含"
        htmlFor="assertion-body-not-contains"
        hint="用于排除错误页。"
        error={errors.bodyNotContains}
      >
        <Input
          id="assertion-body-not-contains"
          value={values.bodyNotContains}
          onChange={(event) => update({ ...values, bodyNotContains: event.target.value })}
          data-testid="field-assertion-body-not-contains"
        />
      </FormField>
    </>
  );
}

function JsonFields({
  values,
  errors,
  update,
}: {
  values: AssertionFormValues;
  errors: AssertionFormErrors;
  update: Update;
}) {
  return (
    <div className="grid grid-cols-1 gap-3 rounded-sm border border-border-soft p-3 min-[720px]:col-span-2 min-[720px]:grid-cols-3">
      <FormField
        label="JSON 路径"
        htmlFor="assertion-json-path"
        hint="如 data.items[0].id。"
        error={errors.jsonPath}
      >
        <Input
          id="assertion-json-path"
          className="font-mono"
          value={values.jsonPath}
          onChange={(event) => update({ ...values, jsonPath: event.target.value })}
          data-testid="field-assertion-json-path"
        />
      </FormField>
      <FormField label="匹配方式" htmlFor="assertion-json-mode">
        <NativeSelect
          id="assertion-json-mode"
          value={values.jsonMode}
          onChange={(event) =>
            update({ ...values, jsonMode: event.target.value as 'exists' | 'equals' })
          }
          data-testid="field-assertion-json-mode"
        >
          <option value="exists">存在</option>
          <option value="equals">等值</option>
        </NativeSelect>
      </FormField>
      {values.jsonMode === 'equals' ? (
        <FormField
          label="期望值"
          htmlFor="assertion-json-value"
          hint='JSON 标量，如 7 或 "ok"。'
          error={errors.jsonValue}
        >
          <Input
            id="assertion-json-value"
            className="font-mono"
            value={values.jsonValue}
            onChange={(event) => update({ ...values, jsonValue: event.target.value })}
            data-testid="field-assertion-json-value"
          />
        </FormField>
      ) : null}
    </div>
  );
}

function HttpAssertionFields({
  values,
  errors,
  method,
  update,
}: {
  values: AssertionFormValues;
  errors: AssertionFormErrors;
  method: 'GET' | 'HEAD';
  update: Update;
}) {
  return (
    <div className="grid grid-cols-1 gap-4 min-[720px]:grid-cols-2">
      <HeaderAndTimeFields values={values} errors={errors} update={update} />
      {method === 'GET' ? (
        <>
          <KeywordFields values={values} errors={errors} update={update} />
          <JsonFields values={values} errors={errors} update={update} />
        </>
      ) : (
        <p role="status" className="text-hint text-warn min-[720px]:col-span-2">
          HEAD 不读取响应体，只能校验响应头与响应时间。
        </p>
      )}
    </div>
  );
}

export function ServiceAssertionFields({
  values,
  errors,
  method,
  update,
}: {
  values: AssertionFormValues;
  errors: AssertionFormErrors;
  method: 'GET' | 'HEAD';
  update: Update;
}) {
  const count = assertionCountOf(values);
  const [expanded, setExpanded] = useState(() => hasAssertions(values));
  return (
    <section
      aria-labelledby="monitor-assertions-title"
      data-testid="monitor-assertions"
      className="rounded-sm border border-border-soft bg-surface-sunken p-3"
    >
      <AssertionSectionHeader
        count={count}
        expanded={expanded}
        onToggle={() => setExpanded((previous) => !previous)}
      />
      {!expanded ? (
        <p className="mt-2 text-hint text-dim">不校验响应内容，只按状态码判定。</p>
      ) : (
        <div id="monitor-assertions-body" className="mt-3 flex flex-col gap-3">
          <p className="text-hint text-dim">
            按状态码 → 响应时间 → 响应头 → 响应体 → JSON 校验，第一个失败即判定。
          </p>
          {errors.form ? (
            <p role="alert" className="text-meta text-danger">
              {errors.form}
            </p>
          ) : null}
          <HttpAssertionFields values={values} errors={errors} method={method} update={update} />
          {method === 'GET' ? (
            <p className="text-hint text-warn">
              只读取正文前 256 KiB；二进制或压缩响应按校验失败处理。
            </p>
          ) : null}
          <p className="text-hint text-dim">断言值不加密，不要填写密钥或隐私内容。</p>
          <p className="text-hint text-dim">修改断言下一次探测生效，不清空历史。</p>
        </div>
      )}
    </section>
  );
}
