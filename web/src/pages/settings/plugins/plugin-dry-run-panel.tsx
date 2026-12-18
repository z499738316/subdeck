import type { FormEvent, ReactNode } from 'react';
import { FormErrorSummary } from '@/components/common/form-error-summary';
import { FormField } from '@/components/common/form-field';
import { SectionPanel } from '@/components/common/section-panel';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { formatBytes } from '@/lib/format';
import { PluginDryRunResult } from './plugin-dry-run-result';
import {
  CONTENT_TYPE_LABELS,
  DRY_RUN_FORMATS,
  FORMAT_LABELS,
  contentTypesForFormat,
  contentTypeHint,
  errorCategoryLabel,
  ruleTypeForFormat,
  ruleTypeLabel,
  type DryRunContentType,
  type DryRunFormat,
} from './plugin-model';
import { usePluginDryRun } from './use-plugin-dry-run';

type DryRun = ReturnType<typeof usePluginDryRun>;

function SelectTriggerProps({
  id,
  error,
  describedBy,
}: {
  id: string;
  error?: string;
  describedBy?: string;
}) {
  return {
    id,
    'aria-invalid': error ? true : undefined,
    'aria-describedby':
      [error ? `${id}-error` : null, describedBy].filter(Boolean).join(' ') || undefined,
    className: error ? 'border-danger bg-danger-soft' : undefined,
  };
}

function DryRunContentField({ dryRun }: { dryRun: DryRun }) {
  const error = dryRun.fieldErrors.content ?? dryRun.sizeError ?? undefined;
  return (
    <FormField
      label="样例内容"
      htmlFor="plugin-dryrun-content"
      hint="可留空；≤256 KiB"
      counter={`${formatBytes(dryRun.bytes)} / 256 KiB`}
      error={error}
    >
      <Textarea
        id="plugin-dryrun-content"
        data-testid="field-dryrun-content"
        className="min-h-[140px] font-mono text-meta"
        spellCheck={false}
        value={dryRun.content}
        onChange={(event) => dryRun.onContentChange(event.target.value)}
      />
    </FormField>
  );
}

function DryRunFormatField({ dryRun }: { dryRun: DryRun }) {
  const error = dryRun.fieldErrors.format;
  return (
    <FormField label="输出格式" htmlFor="plugin-dryrun-format" error={error}>
      <Select
        value={dryRun.format}
        onValueChange={(value) => dryRun.onFormatChange(value as DryRunFormat)}
      >
        <SelectTrigger
          data-testid="field-dryrun-format"
          {...SelectTriggerProps({ id: 'plugin-dryrun-format', error })}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {DRY_RUN_FORMATS.map((format) => (
            <SelectItem key={format} value={format}>
              {FORMAT_LABELS[format]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </FormField>
  );
}

function DryRunContentTypeField({ dryRun }: { dryRun: DryRun }) {
  const error = dryRun.fieldErrors.contentType;
  const options = contentTypesForFormat(dryRun.format);
  return (
    <FormField
      label="内容类型"
      htmlFor="plugin-dryrun-content-type"
      hint={contentTypeHint(dryRun.format)}
      error={error}
    >
      <Select
        value={dryRun.contentType}
        onValueChange={(value) => dryRun.onContentTypeChange(value as DryRunContentType)}
      >
        <SelectTrigger
          data-testid="field-dryrun-content-type"
          {...SelectTriggerProps({
            id: 'plugin-dryrun-content-type',
            error,
            describedBy: 'plugin-dryrun-content-type-hint',
          })}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((contentType) => (
            <SelectItem key={contentType} value={contentType}>
              {CONTENT_TYPE_LABELS[contentType]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </FormField>
  );
}

function DryRunRuleType({ format }: { format: DryRunFormat }) {
  const ruleType = ruleTypeForFormat(format);
  return (
    <dl data-testid="plugin-dryrun-rule-type" className="text-meta text-muted">
      <div className="flex flex-wrap items-center gap-x-1">
        <dt>规则类型：</dt>
        <dd>
          {ruleTypeLabel(ruleType)}（{ruleType}）
        </dd>
        <dd className="text-dim">由输出格式推导</dd>
      </div>
    </dl>
  );
}

function DryRunOutcomeView({ dryRun }: { dryRun: DryRun }) {
  const outcome = dryRun.outcome;
  if (!outcome) return null;
  if (outcome.kind === 'failure') {
    return (
      <div
        role="alert"
        data-testid="plugin-dryrun-error"
        className="flex flex-col gap-1 rounded-sm border border-danger/40 bg-danger-soft p-3 text-meta"
      >
        <p className="text-body font-semibold text-danger">
          试运行失败：{errorCategoryLabel(outcome.errorCategory)}
        </p>
        <p className="text-text-soft">
          输入 {formatBytes(outcome.inputBytes)} · 耗时 {outcome.durationMs} ms
        </p>
      </div>
    );
  }
  return (
    <PluginDryRunResult
      key={outcome.runId}
      content={outcome.snapshot.content}
      contentType={outcome.snapshot.contentType}
      output={outcome.output}
      inputBytes={outcome.inputBytes}
      outputBytes={outcome.outputBytes}
      durationMs={outcome.durationMs}
    />
  );
}

function DryRunResultArea({ dryRun }: { dryRun: DryRun }) {
  let body: ReactNode;
  if (dryRun.running) {
    body = (
      <p role="status" className="text-meta text-muted">
        正在运行试运行…
      </p>
    );
  } else if (dryRun.requestError) {
    body = (
      <p
        role="alert"
        data-testid="plugin-dryrun-request-error"
        className="rounded-sm border border-danger/40 bg-danger-soft px-3 py-2 text-meta text-danger"
      >
        {dryRun.requestError}
      </p>
    );
  } else if (dryRun.outcome) {
    body = <DryRunOutcomeView dryRun={dryRun} />;
  } else if (!dryRun.errorItems.length) {
    body = <p className="text-meta text-muted">填写样例后运行；结果只在本页显示。</p>;
  }
  return (
    <div
      data-testid="plugin-dryrun-result"
      className="min-h-[120px] border-t border-border-soft pt-4"
    >
      <div className="flex flex-col gap-3">
        {dryRun.errorItems.length ? (
          <FormErrorSummary errors={dryRun.errorItems} focusOnMount />
        ) : null}
        {body}
      </div>
    </div>
  );
}

export function PluginDryRunPanel({
  pluginId,
  onNotFound,
}: {
  pluginId: string;
  onNotFound?: () => void;
}) {
  const dryRun = usePluginDryRun(pluginId, onNotFound);
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    dryRun.submit();
  };
  return (
    <SectionPanel title="试运行" meta="不影响公开输出" data-testid="panel-plugin-dryrun">
      <form noValidate className="flex flex-col gap-4" onSubmit={onSubmit}>
        <DryRunContentField dryRun={dryRun} />
        <div className="grid grid-cols-1 gap-4 min-[720px]:grid-cols-2">
          <DryRunFormatField dryRun={dryRun} />
          <DryRunContentTypeField dryRun={dryRun} />
        </div>
        <DryRunRuleType format={dryRun.format} />
        <div>
          <Button
            type="submit"
            variant="primary"
            size="md"
            loading={dryRun.running}
            loadingLabel="运行中"
            disabled={dryRun.running || Boolean(dryRun.sizeError)}
            data-testid="action-run-dryrun"
          >
            试运行
          </Button>
        </div>
      </form>
      <div className="mt-4">
        <DryRunResultArea dryRun={dryRun} />
      </div>
    </SectionPanel>
  );
}
