import { useState } from 'react';
import { ChevronDown, Copy } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { copyText } from '@/lib/copy';
import { toast } from '@/lib/toast';

const OVERRIDE_TEXT =
  '在安装配置中设置探测目标（变量名以安装脚本为准）。只接受 IPv4/IPv6 字面量或域名；不接受 URL、端口、路径；目标不写入日志、审计、上报载荷。';

const PING_ROWS: { label: string; value: string }[] = [
  { label: '默认目标', value: '223.5.5.5' },
  { label: '探测口径', value: '每周期 3 个 ICMP echo · 单包超时 1 秒 · 总预算 ≤5 秒' },
  { label: '权限', value: '需 root 或 CAP_NET_RAW；权限不足时两项「—」，其他指标照常上报' },
  {
    label: '结果',
    value: '3/3 → 延迟均值 + 0.0%；2/3 → 33.3%；0/3 → 延迟 — + 100.0%；未执行 → 两项 —',
  },
];

async function copyOverrideText() {
  const result = await copyText(OVERRIDE_TEXT);
  if (result.ok) toast.success('复制成功');
  else toast.error('复制失败，请手动复制');
}

/** 延迟探测目标与权限（默认折叠；覆盖目标入口按安装脚本能力展示）。 */
export function HostPingDetails() {
  const [open, setOpen] = useState(false);
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger asChild>
        <button
          type="button"
          data-testid="host-ping-details"
          className="flex w-full items-center justify-between gap-2 rounded-sm border border-border-soft bg-surface-sunken px-3 py-2 text-left text-label text-text-soft hover:bg-surface-hover"
        >
          延迟探测目标与权限
          <ChevronDown
            aria-hidden
            className={`size-4 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`}
          />
        </button>
      </CollapsibleTrigger>
      <CollapsibleContent className="flex flex-col gap-2 px-3 pt-3 text-meta">
        {PING_ROWS.map((row) => (
          <div key={row.label} className="flex flex-wrap gap-x-2">
            <span className="text-dim">{row.label}</span>
            <span className={row.label === '默认目标' ? 'font-mono text-text-soft' : 'text-muted'}>
              {row.value}
            </span>
          </div>
        ))}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="min-w-0 flex-1 text-muted">
            覆盖目标：在安装配置中设置探测目标（变量名以安装脚本为准）。
          </span>
          <Button
            variant="secondary"
            size="sm"
            className="gap-1.5"
            onClick={() => void copyOverrideText()}
          >
            <Copy aria-hidden className="size-3.5" />
            复制覆盖说明
          </Button>
        </div>
        <p className="text-dim">
          只接受 IPv4/IPv6 字面量或域名；不接受 URL、端口、路径；目标不写入日志、审计、上报载荷。
        </p>
        <p className="text-dim">
          旧采集器缺延迟/虚拟化字段时卡片显示「—」，重装后恢复；不阻塞主指标。
        </p>
      </CollapsibleContent>
    </Collapsible>
  );
}
