/*
 * 模型抽屉 · 价格：启用计费 switch + 四模式字段 + 类型默认单位 + 全 0/试算。
 * 仅行价/未计费；没有集群默认/继承；chat 禁 per_unit。
 */
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { AI_UNIT_DEFAULT_SIZE, aiDefaultBillingUnit } from '@/lib/ai-model-pricing';
import { PricingFields } from '../ai-model/billing/pricing-fields';
import {
  pricingPreviewValues,
  type PricingFieldKey,
  type PricingFieldValues,
} from '../ai-model/billing/pricing-values';
import { PricingPreviewPanel } from '../ai-model/billing/pricing-preview-panel';
import { usePricingPreview } from '../ai-model/use-pricing-preview';
import type { ClusterEditor } from './use-cluster-editor';

function draftPricingValues(editor: ClusterEditor): PricingFieldValues {
  const pricing = editor.drawer.draft?.pricing;
  const defaultUnit = aiDefaultBillingUnit(editor.drawer.effectiveType);
  return {
    mode: pricing?.mode ?? 'usage',
    expression: pricing?.expression ?? '',
    input: pricing?.input ?? '',
    output: pricing?.output ?? '',
    cacheWrite: pricing?.cacheWrite ?? '',
    cacheRead: pricing?.cacheRead ?? '',
    request: pricing?.request ?? '',
    multiplier: pricing?.multiplier ?? '1',
    unit: (pricing?.unit || defaultUnit) as PricingFieldValues['unit'],
    unitSize: pricing?.unitSize ?? '',
    unitPrice: pricing?.unitPrice ?? '',
  };
}

function PricingPreview({ editor }: { editor: ClusterEditor }) {
  const values = pricingPreviewValues(draftPricingValues(editor));
  const preview = usePricingPreview(values);
  return <PricingPreviewPanel editor={{ values }} preview={preview} />;
}

function UnitFixButton({ editor }: { editor: ClusterEditor }) {
  if (!editor.drawer.errors.pricingFields.unit) return null;
  return (
    <div>
      <Button
        variant="secondary"
        size="sm"
        onClick={() => {
          const unit = aiDefaultBillingUnit(editor.drawer.effectiveType);
          editor.drawer.updatePricing({
            unit,
            unitSize: String(AI_UNIT_DEFAULT_SIZE[unit] ?? 1),
          });
        }}
      >
        使用类型默认单位
      </Button>
    </div>
  );
}

function PricingSwitch({ editor }: { editor: ClusterEditor }) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-sm border border-border-soft bg-surface-sunken p-2.5">
      <div className="min-w-0">
        <Label htmlFor="drawer-pricing-enabled" className="text-label font-medium text-text-soft">
          启用计费
        </Label>
        <p className="mt-0.5 text-meta text-muted">
          {editor.drawer.pricingEnabled ? '按本模型价格计费。' : '未计费；仍记录用量。'}
        </p>
      </div>
      <Switch
        id="drawer-pricing-enabled"
        aria-label="启用计费"
        data-testid="drawer-pricing-enabled"
        checked={editor.drawer.pricingEnabled}
        onCheckedChange={editor.drawer.setPricingEnabled}
      />
    </div>
  );
}

function PricingFieldsBlock({ editor }: { editor: ClusterEditor }) {
  const drawer = editor.drawer;
  const errors = drawer.errors.pricingFields as Partial<Record<PricingFieldKey, string>>;
  return (
    <div className="flex flex-col gap-3">
      <p className="text-meta text-muted" data-testid="drawer-pricing-note">
        修改价格只影响之后的请求，历史费用不变。
      </p>
      <PricingFields
        values={draftPricingValues(editor)}
        modelType={drawer.effectiveType}
        errors={errors}
        onChange={(patch) => drawer.updatePricing(patch)}
        testIdPrefix="drawer-pricing"
      />
      {errors.mode ? (
        <p role="alert" className="text-meta text-danger">
          {errors.mode}
        </p>
      ) : null}
      {drawer.pricingAllZero ? (
        <p role="alert" className="text-meta text-warn">
          所有价格为 0，费用将计为 0。
        </p>
      ) : null}
      <UnitFixButton editor={editor} />
      <div className="border-t border-border-soft pt-3">
        <p className="mb-2 text-meta text-muted">试算不影响保存；试算失败不阻止完成。</p>
        <PricingPreview editor={editor} />
      </div>
    </div>
  );
}

export function ModelPricingFields({ editor }: { editor: ClusterEditor }) {
  const drawer = editor.drawer;
  if (!drawer.draft) return null;
  return (
    <section
      id="drawer-pricing"
      data-testid="drawer-pricing"
      aria-label="价格"
      tabIndex={-1}
      className="flex flex-col gap-3 border-b border-border-soft pb-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-label font-semibold text-text-soft">价格</h3>
        <Badge tone="neutral">{drawer.pricingEnabled ? '已计费' : '未计费'}</Badge>
      </div>
      <PricingSwitch editor={editor} />
      {drawer.pricingEnabled ? (
        <PricingFieldsBlock editor={editor} />
      ) : (
        <p className="text-meta text-muted">未计费；仍记录用量。</p>
      )}
    </section>
  );
}
