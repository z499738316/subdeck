/**
 * 能力弹窗「残留名称可移除」行（Phase 4 批 5，02-ui §3.5 / §5.8）：不在启用角色中的
 * 可见性名单名称可在此移除；移除只改本地 selected，保存才提交；焦点移到下一行移除
 * 或（无剩余时）启用该能力复选框。
 */
import * as React from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';

export interface CapabilityResidueListProps {
  residue: string[];
  allRoleNames: ReadonlySet<string>;
  onRemove(name: string): void;
}

export function CapabilityResidueList({
  residue,
  allRoleNames,
  onRemove,
}: CapabilityResidueListProps): React.ReactElement | null {
  const refs = React.useRef<Record<string, HTMLButtonElement | null>>({});
  const [pendingFocus, setPendingFocus] = React.useState<string | null | undefined>(undefined);
  React.useEffect(() => {
    if (pendingFocus === undefined) return;
    const target = pendingFocus === null ? null : refs.current[pendingFocus];
    if (target) target.focus();
    else document.getElementById('capability-enabled')?.focus();
    setPendingFocus(undefined);
  }, [pendingFocus]);
  if (residue.length === 0) return null;
  const remove = (name: string, index: number): void => {
    setPendingFocus(residue[index + 1] ?? null);
    onRemove(name);
  };
  return (
    <div
      className="mt-3 border-t border-border-soft pt-2"
      data-testid="capability-visibility-residue"
    >
      <p className="text-meta text-muted">以下名称不在启用角色中，可移除</p>
      <ul>
        {residue.map((name, index) => (
          <li key={name} className="flex min-h-10 items-center justify-between gap-2">
            <span className="flex min-w-0 items-center gap-2">
              <span className="truncate text-sm" title={name}>
                {name}
              </span>
              <Badge tone="warn" outlined>
                {allRoleNames.has(name) ? '停用' : '不存在'}
              </Badge>
            </span>
            <Button
              ref={(node) => {
                refs.current[name] = node;
              }}
              variant="ghost"
              size="sm"
              aria-label={`移除 ${name}`}
              data-testid="capability-residue-remove"
              onClick={() => remove(name, index)}
            >
              移除
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}
