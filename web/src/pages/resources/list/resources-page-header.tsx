import { Link } from 'react-router-dom';
import { Plus, Sparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { SceneHeader } from '@/components/effects/scene-header';
import type { FilterCounts } from '@/lib/resource-type-filters';

export interface McpHeaderState {
  /** 内置（存在时 1）+ 外部。 */
  total: number;
  external: number;
  /** 数据就绪（已加载且未失败）；未就绪时不显示 pill。 */
  ready: boolean;
}

/** 资源配置页与 MCP 类型子视图共用页头；MCP 激活时只保留「新建 MCP」。 */
export function ResourcesPageHeader({
  onCreate,
  counts,
  resultCount,
  mcp,
  onCreateMcp,
}: {
  onCreate?: () => void;
  counts: FilterCounts;
  resultCount: number;
  mcp?: McpHeaderState;
  onCreateMcp?: () => void;
}) {
  const pill = mcp
    ? mcp.ready
      ? `${mcp.total} 个 MCP · ${mcp.external} 个外部`
      : undefined
    : typeof counts.all === 'number'
      ? `${counts.all} 条 · ${resultCount} 个结果`
      : undefined;
  return (
    <SceneHeader
      variant="full"
      index="01"
      eyebrow="资源配置"
      title="资源配置"
      description="集中管理规则、TVBox、书源、订阅清单、AI 模型、通用文件与 MCP 服务；MCP 聚合并入聚合页，可按类型筛选、启停和检查。"
      pill={pill}
      actions={
        mcp ? (
          <Button size="sm" onClick={onCreateMcp} data-testid="action-new-mcp">
            <Plus aria-hidden className="size-3.5" />
            新建 MCP
          </Button>
        ) : (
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
        )
      }
    />
  );
}
