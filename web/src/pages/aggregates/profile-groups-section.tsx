import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input, NativeSelect } from '@/components/ui/input';
import { FormField } from '@/components/common/form-field';
import { clampInterval, type ProfileConfig, type ProfileGroup } from './profile-model';
import { moveItem } from './profile-list-sections';
import { InlineNote } from './ui-bits';

function GroupMembersInput({
  group,
  index,
  onChange,
}: {
  group: ProfileGroup;
  index: number;
  onChange: (members: ProfileGroup['members']) => void;
}) {
  return (
    <FormField
      label="成员"
      htmlFor={`profile-group-members-${index}`}
      hint="逗号分隔；可引用订阅名、策略组名、DIRECT、REJECT。服务端会自动推断类型。"
    >
      <Input
        id={`profile-group-members-${index}`}
        value={group.members.map((member) => member.name).join(', ')}
        onChange={(event) =>
          onChange(
            event.target.value
              .split(/[,，]/)
              .map((name) => name.trim())
              .filter(Boolean)
              .slice(0, 50)
              .map((name) => ({ name })),
          )
        }
      />
    </FormField>
  );
}

function GroupBasicFields({
  group,
  index,
  onChange,
}: {
  group: ProfileGroup;
  index: number;
  onChange: (next: ProfileGroup) => void;
}) {
  return (
    <>
      <FormField label="名称" htmlFor={`profile-group-name-${index}`} required>
        <Input
          id={`profile-group-name-${index}`}
          value={group.name}
          maxLength={40}
          onChange={(event) => onChange({ ...group, name: event.target.value })}
        />
      </FormField>
      <FormField label="类型" htmlFor={`profile-group-type-${index}`}>
        <NativeSelect
          id={`profile-group-type-${index}`}
          value={group.type}
          onChange={(event) => onChange({ ...group, type: event.target.value })}
        >
          {['select', 'url-test', 'fallback', 'load-balance'].map((type) => (
            <option key={type} value={type}>
              {type}
            </option>
          ))}
        </NativeSelect>
      </FormField>
      <FormField label="测试地址" htmlFor={`profile-group-url-${index}`}>
        <Input
          id={`profile-group-url-${index}`}
          value={group.testUrl}
          onChange={(event) => onChange({ ...group, testUrl: event.target.value })}
        />
      </FormField>
      <FormField label="测速间隔（秒）" htmlFor={`profile-group-interval-${index}`}>
        <Input
          id={`profile-group-interval-${index}`}
          type="number"
          min={30}
          max={86400}
          value={group.interval}
          onChange={(event) =>
            onChange({ ...group, interval: clampInterval(event.target.value, 300, 30, 86400) })
          }
        />
      </FormField>
    </>
  );
}

function GroupFields({
  group,
  index,
  onChange,
}: {
  group: ProfileGroup;
  index: number;
  onChange: (next: ProfileGroup) => void;
}) {
  if (group.builtin) {
    return (
      <div className="rounded-sm border border-border-soft bg-surface-sunken p-3 text-meta text-muted">
        内置策略组「{group.name}」由客户端固定提供，不可编辑。
      </div>
    );
  }
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <GroupBasicFields group={group} index={index} onChange={onChange} />
      <div className="sm:col-span-2">
        <GroupMembersInput
          group={group}
          index={index}
          onChange={(members) => onChange({ ...group, members })}
        />
      </div>
    </div>
  );
}

function GroupCardActions({
  group,
  index,
  count,
  onMove,
  onRemove,
}: {
  group: ProfileGroup;
  index: number;
  count: number;
  onMove: (from: number, to: number) => void;
  onRemove: () => void;
}) {
  return (
    <span className="ml-auto flex gap-1">
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="上移策略组"
        disabled={index === 0}
        onClick={(event) => {
          event.preventDefault();
          onMove(index, index - 1);
        }}
      >
        <ArrowUp aria-hidden className="size-3.5" />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="下移策略组"
        disabled={index >= count - 1}
        onClick={(event) => {
          event.preventDefault();
          onMove(index, index + 1);
        }}
      >
        <ArrowDown aria-hidden className="size-3.5" />
      </Button>
      <Button
        variant="danger-outline"
        size="icon-sm"
        aria-label="删除策略组"
        disabled={group.builtin}
        onClick={(event) => {
          event.preventDefault();
          onRemove();
        }}
      >
        <Trash2 aria-hidden className="size-3.5" />
      </Button>
    </span>
  );
}

function GroupCard({
  group,
  index,
  count,
  onMove,
  onChange,
  onRemove,
}: {
  group: ProfileGroup;
  index: number;
  count: number;
  onMove: (from: number, to: number) => void;
  onChange: (next: ProfileGroup) => void;
  onRemove: () => void;
}) {
  return (
    <details className="rounded-sm border border-border-soft bg-surface" open={!group.builtin}>
      <summary className="flex min-h-10 cursor-pointer flex-wrap items-center gap-2 px-3 py-2">
        <span className="font-mono text-meta text-accent">
          {String(index + 1).padStart(2, '0')}
        </span>
        <span className="font-semibold text-text">{group.name}</span>
        <span className="text-meta text-muted">{group.builtin ? '内置' : group.type}</span>
        <span className="text-meta text-dim">{group.members.length} 成员</span>
        <GroupCardActions
          group={group}
          index={index}
          count={count}
          onMove={onMove}
          onRemove={onRemove}
        />
      </summary>
      <div className="border-t border-border-soft p-3">
        <GroupFields group={group} index={index} onChange={onChange} />
      </div>
    </details>
  );
}

export function ProfileGroupsSection({
  config,
  onChange,
}: {
  config: ProfileConfig;
  onChange: (groups: ProfileGroup[]) => void;
}) {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="secondary"
          size="sm"
          disabled={config.groups.length >= 20}
          onClick={() =>
            onChange([
              ...config.groups,
              {
                name: `GROUP-${config.groups.length + 1}`,
                type: 'select',
                builtin: false,
                members: [],
                testUrl: 'https://www.gstatic.com/generate_204',
                interval: 300,
              },
            ])
          }
        >
          <Plus aria-hidden className="size-3.5" />
          添加策略组
        </Button>
        <InlineNote>最多 20 组、每组 50 成员；改名前先更新其他组的成员引用。</InlineNote>
      </div>
      {config.groups.map((group, index) => (
        <GroupCard
          key={`${group.name}-${index}`}
          group={group}
          index={index}
          count={config.groups.length}
          onMove={(from, to) => onChange(moveItem(config.groups, from, to))}
          onChange={(next) => onChange(config.groups.map((item, i) => (i === index ? next : item)))}
          onRemove={() => onChange(config.groups.filter((_, i) => i !== index))}
        />
      ))}
    </div>
  );
}
