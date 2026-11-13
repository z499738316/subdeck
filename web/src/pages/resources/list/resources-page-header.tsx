import { Link } from 'react-router-dom';
import { Plus, Sparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { SceneHeader } from '@/components/effects/scene-header';
import type { FilterCounts } from '@/lib/resource-type-filters';

export function ResourcesPageHeader({
  onCreate,
  counts,
  resultCount,
}: {
  onCreate: () => void;
  counts: FilterCounts;
  resultCount: number;
}) {
  return (
    <SceneHeader
      variant="full"
      index="01"
      eyebrow="资源配置"
      title="资源配置"
      description="集中管理规则、TVBox、书源、订阅清单、AI 模型与通用文件；MCP 聚合并入聚合页，可按类型筛选、启停和检查。"
      pill={typeof counts.all === 'number' ? `${counts.all} 条 · ${resultCount} 个结果` : undefined}
      actions={
        <>
          <Button size="sm" variant="secondary" asChild>
            <Link to="/ai">
              <Sparkles aria-hidden className="size-3.5" />
              AI 生成
            </Link>
          </Button>
          <Button size="sm" onClick={onCreate} data-testid="action-new-resource">
            <Plus aria-hidden className="size-3.5" />
            新建资源
          </Button>
        </>
      }
    />
  );
}
