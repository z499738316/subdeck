import { cn } from '@/lib/utils';
import { SCENES, modelTypeInfo, type AiModelTypeValue } from './constants';

export function SceneGuide({ modelType }: { modelType: AiModelTypeValue }) {
  const current = modelTypeInfo(modelType);
  return (
    <div className="flex flex-col gap-2" data-testid="scene-guide">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-label font-medium text-text-soft">使用场景</span>
        <span className="text-meta text-muted">
          场景由模型类型决定，当前为「
          {SCENES.find((scene) => scene.value === current?.scene)?.label ?? '未定义'}」
        </span>
      </div>
      <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4 xl:grid-cols-7">
        {SCENES.map((scene) => {
          const active = current?.scene === scene.value;
          return (
            <div
              key={scene.value}
              data-testid={`scene-${scene.value}`}
              title={scene.description}
              className={cn(
                'rounded-sm border px-2 py-1.5',
                active
                  ? 'border-accent-border bg-accent-soft text-text'
                  : 'border-border-soft bg-surface-sunken text-muted',
              )}
            >
              <div className="text-label font-medium">{scene.label}</div>
              <div className="mt-0.5 text-meta">{scene.description}</div>
              {active ? <div className="mt-1 text-meta text-accent">当前场景</div> : null}
            </div>
          );
        })}
      </div>
      <p className="text-meta text-muted">
        场景用于说明模型用途，不需要单独保存；能力与端点会随类型联动校验。
      </p>
    </div>
  );
}
