/*
 * 订阅聚合卡片左侧操作（订阅类专属）：格式 + 测速（02-ui §2.1）。
 * 从 aggregate-card.tsx 移出：卡片文件保持 ≤600 行；订阅卡左侧操作上限 3 → 4。
 */
import { Copy, Gauge } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { Aggregate } from './aggregate-types';

export function substoreFormatsAction(
  aggregate: Aggregate,
  onFormats: (aggregate: Aggregate) => void,
) {
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={`查看聚合格式 ${aggregate.name}`}
      title="格式"
      onClick={() => onFormats(aggregate)}
      data-testid={`action-formats-${aggregate.id}`}
    >
      <Copy aria-hidden className="size-4" />
    </Button>
  );
}

/**
 * 「测速」图标（02-ui §2.1）：仅订阅聚合渲染；点击打开订阅链接弹窗（弹窗内触发测速）。
 * 权限：与相邻图标操作同层（管理端 Cookie 会话）；PAT 只读账号在 API 层被拒（403 readonly）。
 */
export function SpeedTestAction({
  aggregate,
  onSpeedTest,
}: {
  aggregate: Aggregate;
  onSpeedTest?: (aggregate: Aggregate) => void;
}) {
  // 仅订阅聚合渲染（AC-10 第 5 条：其他聚合类型不显示测速入口）。
  if (typeof onSpeedTest !== 'function' || aggregate.kind !== 'substore') return null;
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={`测速 ${aggregate.name}`}
      title="测速"
      onClick={() => onSpeedTest(aggregate)}
      data-testid={`action-speed-${aggregate.id}`}
    >
      <Gauge aria-hidden className="size-4" />
    </Button>
  );
}
