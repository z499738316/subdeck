import { BrandLogo, BrandWordmark } from '@/components/common/brand';

/** 启动加载态（2.6.5）：与 web/index.html 静态首帧同品牌几何；状态文本已含 subdeck，品牌行不重复播报。 */
export function BootSplash({ label = '正在启动 subdeck' }: { label?: string }) {
  return (
    <div
      className="sd-grid-bg flex min-h-dvh flex-col items-center justify-center gap-[14px] bg-bg px-6"
      role="status"
      aria-live="polite"
    >
      <div aria-hidden className="flex items-center gap-2.5">
        <BrandLogo size="md" />
        <BrandWordmark size="sm" />
      </div>
      <div className="h-px w-40 overflow-hidden bg-border-soft">
        <div className="sd-skeleton h-px w-1/2" />
      </div>
      <p className="text-meta text-muted">{label}</p>
    </div>
  );
}
