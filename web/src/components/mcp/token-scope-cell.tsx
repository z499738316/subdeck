import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import type { McpToken } from '@/lib/api-types';

const NAME_LIMIT = 50;

function renderInvalidScope() {
  return (
    <span className="block min-w-0">
      <span className="block text-meta text-danger">未能读取工具范围，暂按全部已启用处理</span>
    </span>
  );
}

function renderAllEnabledScope() {
  return (
    <span className="block min-w-0">
      <span className="block text-meta text-text-soft">全部已启用</span>
      <Badge tone="warn" className="mt-1">
        可调用全部已启用工具
      </Badge>
      <span className="mt-1 block text-meta text-muted">
        该 Token 可调用全部已启用工具；Profile 不适用于外部端点。
      </span>
    </span>
  );
}

/** 外部 Token 的“工具范围”单元格；空范围 = 全部已启用（AC-02）。 */
export function TokenScopeCell({ token }: { token: McpToken }) {
  const raw = token.toolScope;
  const invalid = raw !== undefined && raw !== null && !Array.isArray(raw);
  const names = Array.isArray(raw)
    ? raw.filter((name): name is string => typeof name === 'string')
    : [];
  if (invalid) {
    return renderInvalidScope();
  }
  if (!names.length) {
    return renderAllEnabledScope();
  }
  const shown = names.slice(0, NAME_LIMIT);
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-1.5">
      <span className="font-mono text-meta text-text-soft">{names.length} 个工具</span>
      <Popover>
        <PopoverTrigger asChild>
          <Button
            size="sm"
            variant="ghost"
            aria-label={`查看 ${token.name} 的工具范围`}
            className="min-h-10"
          >
            查看
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-72 max-w-[calc(100vw-2rem)]" align="start">
          <div className="max-h-56 overflow-y-auto">
            {shown.map((name) => (
              <div key={name} className="break-all font-mono text-meta text-text-soft">
                {name}
              </div>
            ))}
            {names.length > NAME_LIMIT ? (
              <p className="mt-1 text-meta text-muted">等 {names.length} 个</p>
            ) : null}
          </div>
          <div className="mt-2 border-t border-border-soft pt-2 text-meta text-muted">
            <p>共 {names.length} 个工具；仅包含创建时选中的工具。</p>
            <p>如需调整范围，请新建 Token 并撤销旧 Token。</p>
          </div>
        </PopoverContent>
      </Popover>
    </span>
  );
}
