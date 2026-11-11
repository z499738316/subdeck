import { useState } from 'react';
import type { AiLimits } from '@/lib/api-types';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { SectionPanel } from '@/components/common/section-panel';
import { StatReadout } from '@/components/common/stat-readout';
import { formatNumber } from '@/lib/format';
import { CAPABILITY_MAP, MODEL_TYPE_MAP, SCENES, type AiModelTypeValue } from '../constants';
import { applyModelTypeChange, describeTypeChange } from '../form-mapping';
import { CapabilityPicker } from '../capability-picker';
import { ModelTypeGrid } from '../model-type-grid';
import { SceneGuide } from '../scene-guide';
import type { AiModelEditor } from '../use-ai-model-editor';

function LimitsReadout({ limits }: { limits?: AiLimits }) {
  const context = limits?.contextWindow;
  const output = limits?.maxOutputTokens;
  return (
    <div className="rounded-sm border border-border-soft bg-surface-sunken p-3">
      <div className="grid grid-cols-2 gap-3">
        <StatReadout
          label="上下文窗口"
          value={context ? formatNumber(context) : '未配置'}
          unit={context ? 'tokens' : undefined}
        />
        <StatReadout
          label="最大输出"
          value={output ? formatNumber(output) : '未配置'}
          unit={output ? 'tokens' : undefined}
        />
      </div>
      <p className="mt-2 text-meta text-muted">
        限额由后端返回，仅只读展示；本页不新增或修改 limits 字段。
      </p>
    </div>
  );
}

function TypeChangeDialog({
  pending,
  editor,
  onClose,
  onConfirm,
}: {
  pending: AiModelTypeValue | null;
  editor: AiModelEditor;
  onClose: () => void;
  onConfirm: (next: AiModelTypeValue) => void;
}) {
  if (!pending) return null;
  const info = MODEL_TYPE_MAP[pending];
  const scene = SCENES.find((item) => item.value === info?.scene);
  const change = describeTypeChange(editor.values, pending);
  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => (!open ? onClose() : undefined)}
      title={`切换为「${info?.label ?? pending}」？`}
      description={
        <span className="flex flex-col gap-1.5">
          <span>切换模型类型会改变能力、端点和计费单位，保存前可继续编辑。</span>
          {change.removedCapabilities.length ? (
            <span>
              将移除不兼容能力：
              {change.removedCapabilities
                .map((value) => CAPABILITY_MAP[value]?.label ?? value)
                .join('、')}
            </span>
          ) : null}
          {change.endpointsChanged ? <span>端点将替换为该类型的默认端点。</span> : null}
          <span>
            使用场景：{scene?.label ?? '未定义'}；计费单位默认切换为 {info?.defaultUnit}。
          </span>
          {pending === 'tts' ? <span>TTS 会初始化供应商专属配置。</span> : null}
          {editor.values.modelType === 'tts' && pending !== 'tts' ? (
            <span>切离 TTS 会移除供应商专属字段，并释放试听音频。</span>
          ) : null}
        </span>
      }
      confirmLabel="切换类型"
      onConfirm={() => onConfirm(pending)}
    />
  );
}

export function ModelSection({ editor }: { editor: AiModelEditor }) {
  const [pending, setPending] = useState<AiModelTypeValue | null>(null);
  const { values, form } = editor;
  const error = form.formState.errors.modelType?.message;

  const confirm = (next: AiModelTypeValue) => {
    const patch = applyModelTypeChange(values, next);
    form.setValue('modelType', next, { shouldDirty: true, shouldValidate: true });
    form.setValue('capabilities', patch.capabilities ?? [], { shouldDirty: true });
    form.setValue('endpoints', patch.endpoints ?? [], { shouldDirty: true });
    form.setValue('typeConfigText', patch.typeConfigText ?? values.typeConfigText, {
      shouldDirty: true,
    });
    form.setValue('pricingMode', patch.pricingMode ?? values.pricingMode, { shouldDirty: true });
    form.setValue('pricingUnit', patch.pricingUnit ?? values.pricingUnit, { shouldDirty: true });
    form.setValue('pricingUnitSize', patch.pricingUnitSize ?? values.pricingUnitSize, {
      shouldDirty: true,
    });
    form.setValue('baseUrl', patch.baseUrl ?? values.baseUrl, { shouldDirty: true });
    form.clearErrors(['capabilities', 'endpoints']);
    editor.clearTest();
    setPending(null);
  };

  return (
    <div className="flex flex-col gap-4">
      <SectionPanel
        title="模型类型"
        meta="8 种类型 · 类型决定能力、端点与默认计费单位"
        data-testid="section-model-type"
      >
        <div className="flex flex-col gap-3">
          <ModelTypeGrid value={values.modelType} onChange={setPending} />
          {error ? (
            <p role="alert" className="text-meta text-danger">
              {error}
            </p>
          ) : null}
        </div>
      </SectionPanel>
      <SectionPanel title="能力与场景" meta="13 项能力 · 7 个场景">
        <div className="flex flex-col gap-4">
          <CapabilityPicker control={form.control} modelType={values.modelType} />
          <SceneGuide modelType={values.modelType} />
          <LimitsReadout limits={editor.resource.ai?.limits} />
        </div>
      </SectionPanel>
      <TypeChangeDialog
        pending={pending}
        editor={editor}
        onClose={() => setPending(null)}
        onConfirm={confirm}
      />
    </div>
  );
}
