import { cn } from '@/lib/utils';

/*
 * 品牌资产（2.6.5 / 02-ui §1）：全站唯一的新 logo 引用与 subdeck 字标。
 * 图形只在 web/public/favicon.svg 维护一份，这里一律用 <img> 引用同一 URL，
 * 不内联 SVG、不写死 /deck/；字标是真实文本（sub + deck），两段之间无空白。
 */

const LOGO_SIZE: Record<BrandLogoSize, { px: number; box: string }> = {
  '2xs': { px: 20, box: 'size-5' },
  xs: { px: 24, box: 'size-6' },
  sm: { px: 28, box: 'size-7' },
  md: { px: 32, box: 'size-8' },
  lg: { px: 40, box: 'size-10' },
};

export type BrandLogoSize = '2xs' | 'xs' | 'sm' | 'md' | 'lg';
export type BrandWordmarkSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl' | '2xl';

const BRAND_SRC = `${import.meta.env.BASE_URL}favicon.svg`;

/** 品牌图标：不承担可访问名（链接 aria-label / 相邻字标提供），固定尺寸防跳动。 */
export function BrandLogo({
  size = 'sm',
  className,
}: {
  size?: BrandLogoSize;
  className?: string;
}) {
  const { px, box } = LOGO_SIZE[size];
  return (
    <img
      src={BRAND_SRC}
      alt=""
      aria-hidden="true"
      width={px}
      height={px}
      decoding="async"
      data-testid="brand-logo"
      data-size={size}
      className={cn('sd-brand-logo', box, className)}
    />
  );
}

/** subdeck 字标：sub/deck 两段渐变；文本即名称，可选中复制为 subdeck。 */
export function BrandWordmark({
  size = 'md',
  className,
}: {
  size?: BrandWordmarkSize;
  className?: string;
}) {
  return (
    <span
      className={cn('sd-wordmark', className)}
      // 两段 span 之间被 ARIA 名称计算拼成 "sub deck"；显式标注整词，读屏与断言均为 subdeck。
      aria-label="subdeck"
      data-size={size}
      data-testid="brand-wordmark"
    >
      <span className="sd-wordmark-sub">sub</span>
      <span className="sd-wordmark-deck">deck</span>
    </span>
  );
}
