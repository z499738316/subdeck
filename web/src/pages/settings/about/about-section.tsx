import { Database, Shield, Sparkles, Tv } from 'lucide-react';
import { SectionPanel } from '@/components/common/section-panel';
import { Badge } from '@/components/ui/badge';
import { useMe } from '@/hooks/use-data';

const TAGS = [
  { label: 'Nikki', icon: Shield },
  { label: 'TVBox', icon: Tv },
  { label: 'AI', icon: Sparkles },
] as const;

export function AboutSection() {
  const me = useMe();
  const version = typeof me.data?.version === 'string' && me.data.version ? me.data.version : '—';
  return (
    <div data-testid="section-about" className="flex flex-col gap-4">
      <SectionPanel
        title="订阅控制台"
        meta={<span className="font-mono">Sub-Deck v{version}</span>}
        data-testid="panel-about"
      >
        <p className="text-body text-text">
          自托管配置管理：统一管理规则、订阅、MCP、通知与 AI 网关。所有配置保存在本机 SQLite
          数据库，不依赖任何外部服务。
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {TAGS.map((tag) => {
            const Icon = tag.icon;
            return (
              <Badge key={tag.label} tone="neutral">
                <Icon aria-hidden className="size-3" />
                {tag.label}
              </Badge>
            );
          })}
        </div>
        <div className="mt-4 flex items-start gap-2 rounded-sm border border-border-soft bg-surface-sunken px-3 py-2 text-meta text-muted">
          <Database aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          <span>数据只保存在本机；页面不会展示密钥、环境变量、构建路径或数据库位置。</span>
        </div>
      </SectionPanel>
    </div>
  );
}
