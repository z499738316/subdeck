import { AlertTriangle, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useNavigate } from 'react-router-dom';
import { BrandLogo, BrandWordmark } from '@/components/common/brand';

export function ErrorBoundaryPage() {
  const navigate = useNavigate();
  return (
    <div className="sd-grid-bg flex min-h-dvh items-center justify-center bg-bg px-4">
      <div
        data-testid="error-boundary"
        className="w-full max-w-[480px] rounded-lg border border-danger/40 bg-surface p-6 shadow-panel"
      >
        <div className="mb-2 flex items-center gap-2 font-mono text-meta uppercase tracking-label text-danger">
          <AlertTriangle aria-hidden className="size-4" />
          Runtime / Error
        </div>
        <div className="flex items-center gap-2">
          <BrandLogo size="sm" />
          <BrandWordmark size="xl" />
        </div>
        <h1 className="mt-2 text-title font-semibold text-text">遇到问题</h1>
        <p className="mt-2 text-body text-muted">
          页面渲染失败，已停止当前视图以避免继续出错。可以刷新重试，或返回资源列表。
        </p>
        <div className="mt-5 flex flex-wrap gap-2">
          <Button variant="primary" onClick={() => window.location.reload()}>
            <RefreshCw aria-hidden className="size-4" />
            刷新页面
          </Button>
          <Button variant="secondary" onClick={() => navigate('/', { replace: true })}>
            返回资源
          </Button>
        </div>
      </div>
    </div>
  );
}
