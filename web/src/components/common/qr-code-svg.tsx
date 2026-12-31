/*
 * QR 码 SVG 渲染：白底黑码（固定功能图像常量，不随主题反转）、四边 4 模块静区、
 * 单 <path> 绘制全部深色模块（避免数千节点）；不输出链接/标题/描述/敏感属性。
 */
import type { QrMatrix } from '@/lib/qr';
import { cn } from '@/lib/utils';

export const QR_QUIET_ZONE = 4;

function buildModulePath(matrix: QrMatrix): string {
  const parts: string[] = [];
  for (let y = 0; y < matrix.size; y += 1) {
    const row = matrix.rows[y];
    for (let x = 0; x < matrix.size; x += 1) {
      if (row[x]) parts.push(`M${x + QR_QUIET_ZONE} ${y + QR_QUIET_ZONE}h1v1h-1z`);
    }
  }
  return parts.join('');
}

export interface QrCodeSvgProps {
  matrix: QrMatrix;
  /** 仅对象名（如「订阅链接二维码：Clash / mihomo」），不得含 URL/token。 */
  label: string;
  className?: string;
  testId?: string;
}

export function QrCodeSvg({ matrix, label, className, testId }: QrCodeSvgProps) {
  const dimension = matrix.size + QR_QUIET_ZONE * 2;
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${dimension} ${dimension}`}
      xmlns="http://www.w3.org/2000/svg"
      shapeRendering="crispEdges"
      className={cn('block', className)}
      data-testid={testId}
    >
      <rect width={dimension} height={dimension} fill="white" />
      <path d={buildModulePath(matrix)} fill="black" />
    </svg>
  );
}
