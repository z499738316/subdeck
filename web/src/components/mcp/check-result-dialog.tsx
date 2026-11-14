import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { checkCategory, type CheckOutcome } from './check-model';

const NAME_LIMIT = 50;

function statusBadge(outcome: CheckOutcome) {
  if (outcome.status === 'on') {
    return <Badge tone="success">{outcome.recovered ? '已恢复' : '通过'}</Badge>;
  }
  if (outcome.status === 'warn') return <Badge tone="warn">警告</Badge>;
  return <Badge tone="danger">失败</Badge>;
}

function DiffDetails({ label, names }: { label: string; names: string[] }) {
  if (!names.length) return null;
  return (
    <details className="mt-1">
      <summary className="inline-flex min-h-10 cursor-pointer items-center text-meta text-accent">
        {label} {names.length} 个 · 工具名
      </summary>
      <div className="mt-1 flex flex-wrap gap-x-2 gap-y-1">
        {names.slice(0, NAME_LIMIT).map((name) => (
          <span key={name} className="break-all font-mono text-meta text-text-soft">
            {name}
          </span>
        ))}
        {names.length > NAME_LIMIT ? (
          <span className="text-meta text-muted">等 {names.length} 个</span>
        ) : null}
      </div>
    </details>
  );
}

export function CheckResultDialog({
  open,
  onOpenChange,
  aggregationName,
  outcomes,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  aggregationName: string;
  outcomes: CheckOutcome[];
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg" data-testid="dialog-check-results">
        <DialogHeader>
          <DialogTitle>聚合检查结果 · {aggregationName}</DialogTitle>
          <DialogDescription>
            本次检查包含 {outcomes.length} 个成员；仅展示本次结果，关闭后不保留。
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-2">
          {outcomes.map((outcome) => {
            const category = checkCategory(outcome.errorCode);
            return (
              <div
                key={outcome.key}
                className="rounded-sm border border-border-soft bg-surface px-2.5 py-2"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="min-w-0 flex-1 break-all text-label font-medium text-text">
                    {outcome.name}
                  </span>
                  {statusBadge(outcome)}
                  <span className="font-mono text-meta text-muted">
                    工具 {outcome.status === 'on' ? outcome.toolCount : '—'}
                  </span>
                  {outcome.diff ? (
                    <span className="font-mono text-meta text-info">
                      新增 {outcome.diff.added.length} / 删除 {outcome.diff.removed.length}
                    </span>
                  ) : null}
                </div>
                {category ? (
                  <p className="mt-1 text-meta text-text-soft">错误类别：{category}</p>
                ) : null}
                {outcome.status === 'bad' ? (
                  <p className="mt-1 text-meta text-text-soft">本次未更新缓存</p>
                ) : null}
                {outcome.status === 'warn' ? (
                  <p className="mt-1 text-meta text-text-soft">未计算删除</p>
                ) : null}
                {outcome.recovered ? (
                  <p className="mt-1 text-meta text-success">上游已恢复，工具缓存已更新。</p>
                ) : null}
                <DiffDetails label="新增" names={outcome.diff?.added ?? []} />
                <DiffDetails label="删除" names={outcome.diff?.removed ?? []} />
              </div>
            );
          })}
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
