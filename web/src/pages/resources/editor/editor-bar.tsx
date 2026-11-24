import { Link } from 'react-router-dom';
import {
  ChevronLeft,
  CopyPlus,
  FileCode2,
  History,
  MoreHorizontal,
  Save,
  Settings,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { CopyButton } from '@/components/common/copy-button';
import { StatusLamp, statusFromString } from '@/components/common/status-lamp';
import { TypeBadge, RULE_TYPE_LABELS } from '@/components/common/type-badge';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Switch } from '@/components/ui/switch';
import type { ResourceDetail } from '@/lib/api-types';
import { publicAbsoluteUrl } from './editor-utils';

export interface EditorBarMenuActions {
  onOpenVersions: () => void;
  onOpenSettings: () => void;
  onOpenRuleFormat?: () => void;
  onOpenTvboxChecks?: () => void;
  onOpenBookSourceChecks?: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}

export interface EditorBarProps extends EditorBarMenuActions {
  resource: ResourceDetail;
  dirty: boolean;
  saving: boolean;
  enabled: boolean;
  onSave: () => void;
  onToggleEnabled: (enabled: boolean) => void;
}

export function EditorBar({
  resource,
  dirty,
  saving,
  enabled,
  onSave,
  onToggleEnabled,
  ...menu
}: EditorBarProps) {
  return (
    <header
      data-testid="editor-bar"
      className="sticky top-[calc(var(--layout-appbar)+env(safe-area-inset-top))] z-[var(--z-sticky)] -mx-3 mb-3 flex flex-wrap items-center gap-2 border-b border-border-soft bg-bg/95 px-3 py-2 backdrop-blur-none lg:top-[var(--layout-appbar)] lg:-mx-4 lg:px-4"
    >
      <Button asChild variant="ghost" size="sm" className="max-lg:h-10 max-lg:w-10 max-lg:px-0">
        <Link to="/" aria-label="返回资源列表" data-testid="action-back">
          <ChevronLeft aria-hidden className="size-4" />
          <span className="max-lg:sr-only">返回</span>
        </Link>
      </Button>
      <EditorIdentity resource={resource} dirty={dirty} />
      <div className="ml-auto flex flex-wrap items-center justify-end gap-1.5">
        <label
          htmlFor="resource-enabled"
          className="flex h-8 items-center gap-1.5 rounded-sm border border-border-soft bg-surface px-2 text-meta text-muted max-lg:hidden"
        >
          启用
          <Switch
            id="resource-enabled"
            checked={enabled}
            onCheckedChange={onToggleEnabled}
            aria-label="启用资源"
            data-testid="action-toggle-enabled"
          />
        </label>
        <CopyButton
          value={publicAbsoluteUrl(resource.publicPath)}
          label="复制链接"
          objectLabel="公开链接"
          variant="secondary"
          size="sm"
          data-testid="action-copy-public-link"
        />
        <Button
          variant="primary"
          size="sm"
          loading={saving}
          disabled={!dirty}
          onClick={onSave}
          data-testid="editor-save"
          title={dirty ? '保存资源' : '没有未保存修改'}
        >
          <Save aria-hidden className="size-3.5" />
          保存
        </Button>
        <EditorMoreMenu resource={resource} menu={menu} />
      </div>
    </header>
  );
}

function EditorIdentity({ resource, dirty }: { resource: ResourceDetail; dirty: boolean }) {
  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
      <h1 className="max-w-[36vw] truncate text-title-sm font-semibold text-text lg:max-w-[420px]">
        {resource.name}
      </h1>
      <TypeBadge code={resource.kind} />
      {resource.kind === 'rules' ? (
        <TypeBadge code={resource.ruleType} label={RULE_TYPE_LABELS[resource.ruleType]} />
      ) : null}
      <StatusLamp
        status={resource.enabled ? statusFromString('enabled') : statusFromString('disabled')}
        label={resource.enabled ? '已启用' : '已停用'}
      />
      <span className="hidden font-mono text-meta text-dim lg:inline">/{resource.slug}</span>
      {dirty ? (
        <span
          data-testid="editor-dirty"
          className="rounded-xs border border-warn/50 bg-warn-soft px-1.5 py-0.5 text-meta text-warn"
        >
          未保存
        </span>
      ) : null}
    </div>
  );
}

function optionalMenuItems(menu: EditorBarMenuActions) {
  return (
    <>
      {menu.onOpenRuleFormat ? (
        <DropdownMenuItem onSelect={menu.onOpenRuleFormat}>
          <FileCode2 aria-hidden className="size-3.5" />
          规则格式预览
        </DropdownMenuItem>
      ) : null}
      {menu.onOpenTvboxChecks ? (
        <DropdownMenuItem onSelect={menu.onOpenTvboxChecks}>
          <ShieldCheck aria-hidden className="size-3.5" />
          TVBox 体检
        </DropdownMenuItem>
      ) : null}
      {menu.onOpenBookSourceChecks ? (
        <DropdownMenuItem onSelect={menu.onOpenBookSourceChecks}>
          <ShieldCheck aria-hidden className="size-3.5" />
          书源体检
        </DropdownMenuItem>
      ) : null}
    </>
  );
}

function EditorMoreMenu({
  resource,
  menu,
}: {
  resource: ResourceDetail;
  menu: EditorBarMenuActions;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="更多操作"
          data-testid="action-more"
          className="max-lg:h-10 max-lg:w-10"
        >
          <MoreHorizontal aria-hidden className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>资源操作</DropdownMenuLabel>
        <DropdownMenuItem onSelect={menu.onOpenVersions}>
          <History aria-hidden className="size-3.5" />
          历史版本
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={menu.onOpenSettings}>
          <Settings aria-hidden className="size-3.5" />
          资源设置
        </DropdownMenuItem>
        {optionalMenuItems(menu)}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={menu.onDuplicate}>
          <CopyPlus aria-hidden className="size-3.5" />
          复制资源
        </DropdownMenuItem>
        <DropdownMenuItem destructive onSelect={menu.onDelete}>
          <Trash2 aria-hidden className="size-3.5" />
          删除资源
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled>{resource.publicPath}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
