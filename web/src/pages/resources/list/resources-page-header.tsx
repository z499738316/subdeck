import { Link } from 'react-router-dom';
import { Plus, Sparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { PageHeader } from '@/components/common/page-header';

export function ResourcesPageHeader({ onCreate }: { onCreate: () => void }) {
  return (
    <PageHeader
      index="01"
      eyebrow="资源配置"
      title="资源配置"
      description="集中管理规则、TVBox、书源、订阅清单、AI 模型与通用文件；MCP 服务在独立页签维护。"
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
