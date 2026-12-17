import { Input, NativeSelect } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/common/form-field';
import { StatReadout } from '@/components/common/stat-readout';
import { formatNumber } from '@/lib/format';
import { formatPrice } from '../constants';
import { formulaText } from '../form-mapping';
import type { PricingEditorView } from './types';
import type { PricingPreviewState, PreviewResult } from '../use-pricing-preview';

function variableEntries(result: PreviewResult): [string, string][] {
  const variables = result.variables;
  if (!variables) return [];
  if (Array.isArray(variables)) {
    return variables
      .slice(0, 24)
      .map((item, index) => [String(item.name ?? index), String(item.value ?? '')]);
  }
  return Object.entries(variables)
    .slice(0, 24)
    .map(([key, value]) => [key, String(value)]);
}

function PreviewResultView({ result }: { result: PreviewResult }) {
  const variables = variableEntries(result);
  return (
    <div className="flex flex-col gap-2 rounded-sm border border-border-soft bg-surface p-3">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <StatReadout label="试算费用" value={formatPrice(result.cost ?? 0)} tone="accent" />
        <StatReadout label="档位" value={result.tier || '—'} />
        <StatReadout
          label="日期属性"
          value={result.holiday ? '节假日' : result.workday ? '工作日' : '普通日'}
        />
        <StatReadout label="北京时间" value={result.time || '—'} />
      </div>
      {result.warnings?.length ? (
        <ul className="list-disc space-y-0.5 pl-5 text-meta text-warn">
          {result.warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      ) : null}
      {variables.length ? (
        <details>
          <summary className="cursor-pointer text-meta text-muted">试算变量</summary>
          <dl className="mt-1 grid grid-cols-2 gap-x-3 gap-y-0.5 text-meta sm:grid-cols-3">
            {variables.map(([name, value]) => (
              <div key={name} className="flex justify-between gap-2">
                <dt className="font-mono text-text-soft">{name}</dt>
                <dd className="text-muted">{value}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-1 text-hint text-dim break-words">
            实际请求中，units 为命中行计费单位换算前用量；对话模型的新变量为 0。
          </p>
        </details>
      ) : null}
    </div>
  );
}

function ErrorSnippet({
  expression,
  index,
  length,
}: {
  expression: string;
  index?: number;
  length?: number;
}) {
  if (index === undefined) return null;
  const start = Math.max(0, Math.min(index, expression.length));
  const size = Math.max(1, length ?? 1);
  return (
    <pre className="overflow-x-auto rounded-xs border border-danger/40 bg-danger-soft p-2 font-mono text-meta text-text-soft">
      <span>{expression.slice(0, start)}</span>
      <mark className="bg-danger/30 text-text">{expression.slice(start, start + size) || ' '}</mark>
      <span>{expression.slice(start + size)}</span>
    </pre>
  );
}

function pricingPreviewInputs(preview: PricingPreviewState) {
  return (
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
      <FormField label="输入 tokens">
        <Input
          value={preview.sampleInput}
          inputMode="numeric"
          onChange={(event) => preview.setSampleInput(event.target.value)}
        />
      </FormField>
      <FormField label="输出 tokens">
        <Input
          value={preview.sampleOutput}
          inputMode="numeric"
          onChange={(event) => preview.setSampleOutput(event.target.value)}
        />
      </FormField>
      <FormField label="北京时间">
        <NativeSelect
          value={preview.time}
          onChange={(event) => preview.setTime(event.target.value)}
        >
          {preview.presets.map((preset) => (
            <option key={preset.label} value={preset.value}>
              {preset.label}
            </option>
          ))}
        </NativeSelect>
      </FormField>
    </div>
  );
}

function ExpressionPreview({
  editor,
  preview,
}: {
  editor: PricingEditorView;
  preview: PricingPreviewState;
}) {
  return (
    <div className="flex flex-col gap-2 border-t border-border-soft pt-3">
      <div className="text-label font-medium text-text-soft">表达式试算</div>
      {pricingPreviewInputs(preview)}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="secondary"
          size="sm"
          loading={preview.loading}
          onClick={() => void preview.run()}
          data-testid="action-preview-pricing"
        >
          运行试算
        </Button>
        {preview.error ? null : (
          <span className="text-meta text-muted">试算来自服务端，不保存表达式</span>
        )}
      </div>
      {preview.error ? (
        <div
          role="alert"
          className="flex flex-col gap-1 rounded-sm border border-danger/40 bg-danger-soft p-2.5"
        >
          <span className="text-body text-danger">{preview.error.message}</span>
          {preview.error.index !== undefined ? (
            <span className="text-meta text-muted">
              第 {preview.error.index + 1} 个字符附近，长度 {preview.error.length ?? 1}
            </span>
          ) : null}
          <ErrorSnippet
            expression={editor.values.expression}
            index={preview.error.index}
            length={preview.error.length}
          />
        </div>
      ) : null}
      {preview.result ? <PreviewResultView result={preview.result} /> : null}
    </div>
  );
}

export function PricingPreviewPanel({
  editor,
  preview,
}: {
  editor: PricingEditorView;
  preview: PricingPreviewState;
}) {
  if (editor.values.mode === 'expression') {
    return <ExpressionPreview editor={editor} preview={preview} />;
  }
  return (
    <div className="flex flex-wrap items-end gap-4 border-t border-border-soft pt-3">
      <StatReadout
        label="本地试算"
        value={preview.localCost === null ? '—' : formatPrice(preview.localCost)}
        tone="accent"
      />
      <div className="flex min-w-0 flex-col gap-0.5 text-meta text-muted">
        <span>{preview.sampleText}</span>
        <span>{formulaText(editor.values)}</span>
        {preview.localCost !== null ? (
          <span className="font-mono text-text-soft">
            样例费用 {formatNumber(preview.localCost)} 元
          </span>
        ) : null}
      </div>
    </div>
  );
}
