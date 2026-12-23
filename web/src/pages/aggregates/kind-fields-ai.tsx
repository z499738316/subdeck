import * as React from 'react';
import { Target } from 'lucide-react';
import type { Aggregate, Resource } from '@/pages/aggregates/aggregate-types';
import { Button } from '@/components/ui/button';
import { LoadingState } from '@/components/common/loading-state';
import { SectionPanel } from '@/components/common/section-panel';
import { Alert } from './ui-bits';
import { AiErrorSummary } from './ai-editor-errors';
import { useAiErrorFocus, useFirstErrorFocus } from './ai-editor-error-focus';
import {
  aiAggregateSummary,
  aiHealthText,
  type AiAggregateSummary,
  type AiTargetForm,
  type AiTargetResolution,
} from './ai-aggregate-model';
import type { AggregateFormState, AggregateResourcesState } from './aggregate-model';
import {
  AiBaseFields,
  AiBudgetSection,
  AiPublishSection,
  AiTokenSection,
  SectionHeading,
} from './ai-aggregate-fields';
import { AiTargetList } from './ai-target-list';
import { aiEditorResolutions } from './ai-target-resolutions';
import { AiTargetPicker } from './ai-target-picker';
import { AiLegacyNote } from './ai-legacy-note';

type Patch = (next: Partial<AggregateFormState>) => void;

export interface AiFieldsProps {
  form: AggregateFormState;
  patch: Patch;
  existing?: Aggregate | null;
  resources: Resource[];
  resourcesState?: AggregateResourcesState;
  errors?: string[];
  showErrors?: boolean;
}

function targetMetaText(summary: AiAggregateSummary, known: boolean): string {
  const names = known ? `${summary.names} 个对外名` : '对外名 —';
  const health = known ? `健康 ${aiHealthText(summary)}` : '健康 —';
  return `${summary.targets} 个目标 · ${names} · ${health}`;
}

function AiTargetAlerts({
  resourcesState,
  invalidCount,
  allUnavailable,
  onRemoveInvalid,
}: {
  resourcesState?: AggregateResourcesState;
  invalidCount: number;
  allUnavailable: boolean;
  onRemoveInvalid: () => void;
}) {
  if (resourcesState?.error) {
    return (
      <Alert tone="warn" title="模型资源未加载，无法校验目标。">
        <Button variant="secondary" size="sm" onClick={resourcesState.retry}>
          重试
        </Button>
      </Alert>
    );
  }
  if (invalidCount) {
    return (
      <Alert tone="danger" title={`有 ${invalidCount} 个目标需要处理`}>
        <div className="flex flex-wrap items-center gap-2">
          <span>在资源里恢复对外名，或移除后重新添加。</span>
          <Button variant="danger-outline" size="sm" onClick={onRemoveInvalid}>
            移除全部失效目标
          </Button>
        </div>
      </Alert>
    );
  }
  if (allUnavailable) {
    return <Alert tone="warn" title="所有目标当前不可用，请求会返回 503。" />;
  }
  return null;
}

function AiTargetBody({
  form,
  patch,
  resolutions,
  known,
  showErrors,
  addRef,
  onAnnounce,
}: {
  form: AggregateFormState;
  patch: Patch;
  resolutions: AiTargetResolution[];
  known: boolean;
  showErrors: boolean;
  addRef: React.RefObject<HTMLButtonElement | null>;
  onAnnounce: (message: string) => void;
}) {
  return (
    <AiTargetList
      form={form}
      patch={patch}
      resolutions={resolutions}
      known={known}
      loading={false}
      showErrors={showErrors}
      onAnnounce={onAnnounce}
      addButtonRef={addRef}
    />
  );
}

function useTargetAdd(
  form: AggregateFormState,
  patch: Patch,
  resolutions: AiTargetResolution[],
  onAnnounce: (message: string) => void,
) {
  const [pickerOpen, setPickerOpen] = React.useState(false);
  const removeInvalid = () => {
    const next = form.aiTargets.filter((_, index) => !resolutions[index]?.issue);
    patch({ aiTargets: next });
    onAnnounce(`已移除 ${form.aiTargets.length - next.length} 个失效目标`);
  };
  const addTargets = (targets: AiTargetForm[]) => {
    patch({ aiTargets: [...form.aiTargets, ...targets] });
    setPickerOpen(false);
    onAnnounce(`已添加 ${targets.length} 个目标`);
  };
  return { pickerOpen, setPickerOpen, removeInvalid, addTargets };
}

function AddTargetButton({
  addRef,
  disabled,
  onClick,
}: {
  addRef: React.RefObject<HTMLButtonElement | null>;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <Button
      ref={addRef}
      variant="primary"
      size="lg"
      className="h-11"
      disabled={disabled}
      onClick={onClick}
    >
      添加目标
    </Button>
  );
}

function AiTargetPanelBody({
  form,
  patch,
  resolutions,
  known,
  showErrors,
  addRef,
  onAnnounce,
  loading,
}: {
  form: AggregateFormState;
  patch: Patch;
  resolutions: AiTargetResolution[];
  known: boolean;
  showErrors: boolean;
  addRef: React.RefObject<HTMLButtonElement | null>;
  onAnnounce: (message: string) => void;
  loading: boolean;
}) {
  if (loading) return <LoadingState variant="table" rows={3} label="正在加载模型资源" />;
  return (
    <AiTargetBody
      form={form}
      patch={patch}
      resolutions={resolutions}
      known={known}
      showErrors={showErrors}
      addRef={addRef}
      onAnnounce={onAnnounce}
    />
  );
}

function AiTargetPanel({
  form,
  patch,
  resolutions,
  summary,
  known,
  resourcesState,
  showErrors,
  addRef,
  onAnnounce,
  onAddInvalid,
  onOpenPicker,
}: {
  form: AggregateFormState;
  patch: Patch;
  resolutions: AiTargetResolution[];
  summary: AiAggregateSummary;
  known: boolean;
  resourcesState?: AggregateResourcesState;
  showErrors: boolean;
  addRef: React.RefObject<HTMLButtonElement | null>;
  onAnnounce: (message: string) => void;
  onAddInvalid: () => void;
  onOpenPicker: () => void;
}) {
  const loading = Boolean(resourcesState?.loading);
  return (
    <SectionPanel
      data-testid="ai-target-section"
      title={<SectionHeading icon={Target}>目标</SectionHeading>}
      meta={targetMetaText(summary, known)}
      actions={
        <AddTargetButton
          addRef={addRef}
          disabled={loading || Boolean(resourcesState?.error)}
          onClick={onOpenPicker}
        />
      }
      bodyClassName="flex flex-col gap-3"
    >
      <AiTargetAlerts
        resourcesState={resourcesState}
        invalidCount={known ? summary.invalid : 0}
        allUnavailable={known && summary.targets > 0 && summary.available === 0 && !summary.invalid}
        onRemoveInvalid={onAddInvalid}
      />
      <AiTargetPanelBody
        form={form}
        patch={patch}
        resolutions={resolutions}
        known={known}
        showErrors={showErrors}
        addRef={addRef}
        onAnnounce={onAnnounce}
        loading={loading}
      />
    </SectionPanel>
  );
}

function AiTargetSection({
  form,
  patch,
  resolutions,
  summary,
  known,
  resources,
  resourcesState,
  showErrors,
  addRef,
  onAnnounce,
}: {
  form: AggregateFormState;
  patch: Patch;
  resolutions: AiTargetResolution[];
  summary: AiAggregateSummary;
  known: boolean;
  resources: Resource[];
  resourcesState?: AggregateResourcesState;
  showErrors: boolean;
  addRef: React.RefObject<HTMLButtonElement | null>;
  onAnnounce: (message: string) => void;
}) {
  const add = useTargetAdd(form, patch, resolutions, onAnnounce);
  return (
    <>
      <AiTargetPanel
        form={form}
        patch={patch}
        resolutions={resolutions}
        summary={summary}
        known={known}
        resourcesState={resourcesState}
        showErrors={showErrors}
        addRef={addRef}
        onAnnounce={onAnnounce}
        onAddInvalid={add.removeInvalid}
        onOpenPicker={() => add.setPickerOpen(true)}
      />
      <AiTargetPicker
        open={add.pickerOpen}
        onOpenChange={add.setPickerOpen}
        targets={form.aiTargets}
        resources={resources}
        resourcesState={resourcesState}
        returnFocusRef={addRef}
        onAdd={add.addTargets}
      />
    </>
  );
}

function AiFieldsBody({
  form,
  patch,
  existing,
  resources,
  resourcesState,
  errors,
  showErrors,
  known,
  resolutions,
  summary,
  containerRef,
  nameRef,
  addRef,
  tokenRef,
  focusError,
  onAnnounce,
}: AiFieldsProps & {
  known: boolean;
  resolutions: AiTargetResolution[];
  summary: AiAggregateSummary;
  containerRef: React.RefObject<HTMLDivElement | null>;
  nameRef: React.RefObject<HTMLInputElement | null>;
  addRef: React.RefObject<HTMLButtonElement | null>;
  tokenRef: React.RefObject<HTMLDivElement | null>;
  focusError: (message: string) => void;
  onAnnounce: (message: string) => void;
}) {
  return (
    <div ref={containerRef} className="flex flex-col gap-4">
      {errors?.length ? <AiErrorSummary errors={errors} onFocus={focusError} /> : null}
      <AiBaseFields
        form={form}
        patch={patch}
        existing={existing}
        showErrors={showErrors ?? false}
        nameRef={nameRef}
      />
      <AiTargetSection
        form={form}
        patch={patch}
        resolutions={resolutions}
        summary={summary}
        known={known}
        resources={resources}
        resourcesState={resourcesState}
        showErrors={showErrors ?? false}
        addRef={addRef}
        onAnnounce={onAnnounce}
      />
      <AiTokenSection form={form} patch={patch} existing={existing} sectionRef={tokenRef} />
      <AiBudgetSection form={form} patch={patch} />
      <AiPublishSection form={form} patch={patch} showErrors={showErrors ?? false} />
    </div>
  );
}

/** 主备下隐藏字段不产生可见错误：过滤优先级/权重陈旧错误，避免无提示阻断。 */
function visibleAiErrors(errors: string[], mode: AggregateFormState['aiMode']): string[] {
  if (mode !== 'primary_backup') return errors;
  return errors.filter((message) => !message.startsWith('优先级') && !message.startsWith('权重'));
}

/** 模式切换播报（初始挂载不播报）；视图由模式派生，不存在手动视图切换。 */
function useModeAnnouncement(
  mode: AggregateFormState['aiMode'],
  announce: (message: string) => void,
): void {
  const lastMode = React.useRef(mode);
  React.useEffect(() => {
    if (lastMode.current === mode) return;
    lastMode.current = mode;
    announce(
      mode === 'primary_backup'
        ? '已切换为主备模式，目标按顺序排列'
        : '已切换为常规模式，目标按对外名分组',
    );
  }, [mode, announce]);
}

export function AiFields({
  form,
  patch,
  existing,
  resources,
  resourcesState,
  errors = [],
  showErrors = false,
}: AiFieldsProps) {
  const known = !resourcesState || (!resourcesState.loading && !resourcesState.error);
  const resolutions = aiEditorResolutions(form.aiTargets, resources, known);
  const summary = aiAggregateSummary(resolutions);
  const [announcement, setAnnouncement] = React.useState('');
  const containerRef = React.useRef<HTMLDivElement>(null);
  const nameRef = React.useRef<HTMLInputElement>(null);
  const addRef = React.useRef<HTMLButtonElement>(null);
  const tokenRef = React.useRef<HTMLDivElement>(null);
  const visibleErrors = visibleAiErrors(errors, form.aiMode);
  const { focusError } = useAiErrorFocus({
    form,
    patch,
    containerRef,
    nameRef,
    addRef,
    tokenRef,
  });
  useModeAnnouncement(form.aiMode, setAnnouncement);
  useFirstErrorFocus(visibleErrors, showErrors, focusError);
  return (
    <>
      <AiFieldsBody
        form={form}
        patch={patch}
        existing={existing}
        resources={resources}
        resourcesState={resourcesState}
        errors={visibleErrors}
        showErrors={showErrors}
        known={known}
        resolutions={resolutions}
        summary={summary}
        containerRef={containerRef}
        nameRef={nameRef}
        addRef={addRef}
        tokenRef={tokenRef}
        focusError={focusError}
        onAnnounce={setAnnouncement}
      />
      {existing ? (
        <AiLegacyNote existing={existing} hasTargets={form.aiTargets.length > 0} />
      ) : null}
      <p data-testid="ai-announcer" className="sr-only" role="status" aria-live="polite">
        {announcement}
      </p>
    </>
  );
}
