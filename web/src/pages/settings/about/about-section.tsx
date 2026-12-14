import { Database, HardDrive, Shield, Sparkles, Tag, Tv } from 'lucide-react';
import { SectionPanel } from '@/components/common/section-panel';
import { StatStrip } from '@/components/common/page-toolbar';
import { BrandLogo, BrandWordmark } from '@/components/common/brand';
import { Badge } from '@/components/ui/badge';
import { useMe } from '@/hooks/use-data';

const TAGS = [
  { label: 'Nikki', icon: Shield },
  { label: 'TVBox', icon: Tv },
  { label: 'AI', icon: Sparkles },
] as const;

export function AboutSection() {
  const me = useMe();
  const version =
    typeof me.data?.data.version === 'string' && me.data.data.version ? me.data.data.version : '—';
  return (
    <div data-testid="section-about" className="flex flex-col gap-4">
      <SectionPanel
        title={
          <span className="inline-flex items-center gap-2">
            <BrandLogo size="xs" />
            <BrandWordmark size="xl" />
          </span>
        }
        meta={
          <span className="font-mono" data-testid="about-version">
            v{version}
          </span>
        }
        data-testid="panel-about"
      >
        <p className="text-body text-text">
          自托管配置管理：统一管理规则、订阅、MCP、通知与 AI 聚合。所有配置保存在本机 SQLite
          数据库，不依赖任何外部服务。
        </p>
        <StatStrip
          variant="plain"
          ariaLabel="版本与部署信息"
          className="mt-4 lg:grid-cols-3"
          items={[
            { key: 'version', label: '版本', value: `v${version}`, icon: Tag },
            { key: 'data', label: '数据', value: 'SQLite', hint: '保存在本机', icon: HardDrive },
            { key: 'deploy', label: '部署', value: '单机', hint: '自托管', icon: Database },
          ]}
        />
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
