import {
  BookOpen,
  CopyPlus,
  Cpu,
  FileCode2,
  FileText,
  History,
  MoreHorizontal,
  Rss,
  Settings,
  Share2,
  ShieldCheck,
  Trash2,
  Tv,
  type LucideIcon,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { StatusChip } from '@/components/common/status-chip';
import { IconPod, type IconPodKind } from '@/components/common/icon-pod';
import { RULE_TYPE_LABELS, TypeBadge } from '@/components/common/type-badge';
import { shouldInterceptBackClick } from '@/components/common/page-header';
import { useEditorBack } from '@/app/use-editor-back';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Switch } from '@/components/ui/switch';
import { formatBytes } from '@/lib/format';
import type { ResourceDetail } from '@/lib/api-types';
import { contentLanguageLabel, type ContentStats } from './editor-stats';
import { editorBackTarget } from './editor-back-target';
import {
  ResourceEditorHeader,
  type ResourceEditorSaveState,
} from '../shell/resource-editor-header';

/** 页头保存状态：与保存按钮同源，切换分区不重置。 */
function editorSaveState(saving: boolean, dirty: boolean): ResourceEditorSaveState {
  if (saving) return { status: 'busy', label: '正在保存' };
  if (dirty) return { status: 'warn', label: '有未保存修改' };
  return { status: 'ok', label: '已保存' };
}

function editorSummary(resource: ResourceDetail, stats: ContentStats): string {
  return `${contentLanguageLabel(resource)} · ${stats.lines} 行 · ${formatBytes(stats.bytes)}`;
}

function EnabledSwitch({
  enabled,
  onToggle,
}: {
  enabled: boolean;
  onToggle: (enabled: boolean) => void;
}) {
  return (
    <label
      htmlFor="resource-enabled"
      className="flex h-10 items-center gap-1.5 rounded-sm border border-border-soft bg-surface px-2 text-meta text-muted max-lg:border-0 max-lg:bg-transparent max-lg:px-0"
    >
      <span className="max-lg:sr-only">启用</span>
      <Switch
        id="resource-enabled"
        checked={enabled}
        onCheckedChange={onToggle}
        aria-label="启用资源"
        data-testid="action-toggle-enabled"
      />
    </label>
  );
}

/** 资源不再对外发布；公开链接统一在聚合页创建。 */
function AggregatePublishLink() {
  const navigate = useNavigate();
  return (
    <Button
      size="icon-lg"
      variant="secondary"
      aria-label="去聚合发布"
      title="公开链接在聚合页创建"
      onClick={() => navigate('/aggregates')}
      data-testid="action-editor-aggregate"
    >
      <Share2 aria-hidden className="size-4" />
    </Button>
  );
}

export interface EditorPageHeaderProps {
  resource: ResourceDetail;
  dirty: boolean;
  saving: boolean;
  enabled: boolean;
  stats: ContentStats;
  onSave: () => void;
  onToggleEnabled: (enabled: boolean) => void;
  onOpenVersions: () => void;
  onOpenSettings: () => void;
  onOpenRuleFormat?: () => void;
  onOpenTvboxChecks?: () => void;
  onOpenBookSourceChecks?: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}

const EDITOR_ICON: Record<string, { icon: LucideIcon; kind: IconPodKind }> = {
  rules: { icon: FileCode2, kind: 'rules' },
  tvbox_json: { icon: Tv, kind: 'tvbox' },
  legado_book_source: { icon: BookOpen, kind: 'book-source' },
  opml: { icon: Rss, kind: 'file' },
  raw: { icon: FileText, kind: 'file' },
  ai_model: { icon: Cpu, kind: 'ai' },
};

export function editorIconFor(resource: ResourceDetail) {
  return EDITOR_ICON[resource.kind] ?? { icon: FileText, kind: 'generic' as const };
}

function HeaderBadges({ resource }: { resource: ResourceDetail }) {
  return (
    <>
      <TypeBadge code={resource.kind} />
      {resource.kind === 'rules' ? (
        <TypeBadge code={resource.ruleType} label={RULE_TYPE_LABELS[resource.ruleType]} />
      ) : null}
    </>
  );
}

function DirtyBadge({ dirty }: { dirty: boolean }) {
  if (!dirty) return null;
  return (
    <span
      data-testid="editor-dirty"
      className="rounded-xs border border-warn/50 bg-warn-soft px-1.5 py-0.5 text-meta text-warn"
    >
      未保存
    </span>
  );
}

/** 通用资源编辑器页头：统一 shell 页头 + 类型能力槽位。 */
export function EditorPageHeader(props: EditorPageHeaderProps) {
  const { resource, dirty, saving, enabled, stats } = props;
  const icon = editorIconFor(resource);
  const backTo = editorBackTarget(resource);
  const back = useEditorBack(backTo);
  return (
    <ResourceEditorHeader
      backTo={backTo}
      backLabel="返回资源列表"
      onBack={(event) => {
        if (!shouldInterceptBackClick(event)) return;
        event.preventDefault();
        back.go();
      }}
      title={resource.name}
      titleIcon={<IconPod kind={icon.kind} size={40} icon={icon.icon} />}
      badges={<HeaderBadges resource={resource} />}
      status={
        <StatusChip tone={resource.enabled ? 'success' : 'neutral'}>
          {resource.enabled ? '启用' : '停用'}
        </StatusChip>
      }
      saveState={editorSaveState(saving, dirty)}
      dirty={<DirtyBadge dirty={dirty} />}
      summary={editorSummary(resource, stats)}
      enabled={<EnabledSwitch enabled={enabled} onToggle={props.onToggleEnabled} />}
      actions={<AggregatePublishLink />}
      save={{
        onClick: props.onSave,
        disabled: !dirty,
        loading: saving,
        title: dirty ? '保存资源' : '没有未保存修改',
        label: '保存',
        testId: 'editor-save',
      }}
      more={<EditorMoreMenu menu={props} />}
    />
  );
}

type EditorMenuActions = Pick<
  EditorPageHeaderProps,
  | 'onOpenVersions'
  | 'onOpenSettings'
  | 'onOpenRuleFormat'
  | 'onOpenTvboxChecks'
  | 'onOpenBookSourceChecks'
  | 'onDuplicate'
  | 'onDelete'
>;

function MenuAction({
  icon: Icon,
  onSelect,
  label,
  destructive,
}: {
  icon: typeof History;
  onSelect: () => void;
  label: string;
  destructive?: boolean;
}) {
  return (
    <DropdownMenuItem onSelect={onSelect} destructive={destructive}>
      <Icon aria-hidden className="size-3.5" />
      {label}
    </DropdownMenuItem>
  );
}

function optionalMenuItems(menu: EditorMenuActions) {
  return (
    <>
      {menu.onOpenRuleFormat ? (
        <MenuAction icon={FileCode2} onSelect={menu.onOpenRuleFormat} label="规则格式预览" />
      ) : null}
      {menu.onOpenTvboxChecks ? (
        <MenuAction icon={ShieldCheck} onSelect={menu.onOpenTvboxChecks} label="TVBox 体检" />
      ) : null}
      {menu.onOpenBookSourceChecks ? (
        <MenuAction icon={ShieldCheck} onSelect={menu.onOpenBookSourceChecks} label="书源体检" />
      ) : null}
    </>
  );
}

function EditorMoreMenu({ menu }: { menu: EditorMenuActions }) {
  const navigate = useNavigate();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-lg" aria-label="更多操作" data-testid="action-more">
          <MoreHorizontal aria-hidden className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>资源操作</DropdownMenuLabel>
        <MenuAction icon={History} onSelect={menu.onOpenVersions} label="历史版本" />
        <MenuAction icon={Settings} onSelect={menu.onOpenSettings} label="资源设置" />
        {optionalMenuItems(menu)}
        <MenuAction icon={Share2} onSelect={() => navigate('/aggregates')} label="去聚合发布" />
        <DropdownMenuSeparator />
        <MenuAction icon={CopyPlus} onSelect={menu.onDuplicate} label="复制资源" />
        <MenuAction icon={Trash2} onSelect={menu.onDelete} label="删除资源" destructive />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
