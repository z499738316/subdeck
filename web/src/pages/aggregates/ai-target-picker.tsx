import * as React from 'react';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import type { Resource } from '@/pages/aggregates/aggregate-types';
import type { AggregateResourcesState } from './aggregate-model';
import {
  AI_TARGET_DEFAULT_PRIORITY,
  AI_TARGET_DEFAULT_WEIGHT,
  type AiTargetForm,
} from './ai-aggregate-model';
import { PickerContent, PickerFooter } from './ai-target-picker-parts';
import { filterGroups, pickerGroups, type PickerCandidate } from './ai-target-picker-model';

interface PickerModel {
  search: string;
  type: string;
  selected: Set<string>;
  groups: ReturnType<typeof pickerGroups>;
  filtered: ReturnType<typeof pickerGroups>;
  picked: PickerCandidate[];
  setSearch: (value: string) => void;
  setType: (value: string) => void;
  toggle: (key: string) => void;
  clear: () => void;
  add: () => void;
}

function usePickerModel(
  open: boolean,
  resources: Resource[],
  targets: AiTargetForm[],
  onAdd: (targets: AiTargetForm[]) => void,
): PickerModel {
  const [search, setSearch] = React.useState('');
  const [type, setType] = React.useState('all');
  const [selected, setSelected] = React.useState<Set<string>>(new Set());
  React.useEffect(() => {
    if (!open) return;
    setSearch('');
    setType('all');
    setSelected(new Set());
  }, [open]);
  const groups = pickerGroups(resources, targets);
  const filtered = filterGroups(groups, type, search);
  const picked = groups
    .flatMap((group) => group.candidates)
    .filter((candidate) => selected.has(candidate.key) && !candidate.reason);
  const toggle = (key: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const clear = () => {
    setSearch('');
    setType('all');
  };
  const add = () =>
    onAdd?.(
      picked.map((candidate) => ({
        resourceId: candidate.resource.id,
        model: candidate.row.model,
        type: candidate.row.effectiveType,
        mapping: candidate.mapping,
        priority: AI_TARGET_DEFAULT_PRIORITY,
        weight: AI_TARGET_DEFAULT_WEIGHT,
      })),
    );
  return {
    search,
    type,
    selected,
    groups,
    filtered,
    picked,
    setSearch,
    setType,
    toggle,
    clear,
    add,
  };
}

export interface AiTargetPickerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  targets: AiTargetForm[];
  resources: Resource[];
  resourcesState?: AggregateResourcesState;
  returnFocusRef?: React.RefObject<HTMLElement | null>;
  onAdd: (targets: AiTargetForm[]) => void;
}

/** 嵌套目标选择器：按 AI 模型资源分组；只创建目标，不写表单之外的任何状态。 */
export function AiTargetPicker({
  open,
  onOpenChange,
  targets,
  resources,
  resourcesState,
  returnFocusRef,
  onAdd,
}: AiTargetPickerProps) {
  const model = usePickerModel(open, resources, targets, onAdd);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        size="lg"
        data-testid="ai-target-picker"
        onCloseAutoFocus={(event) => {
          if (!returnFocusRef?.current) return;
          event.preventDefault();
          returnFocusRef.current.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>添加目标</DialogTitle>
          <DialogDescription>按对外名选择；一个聚合可包含多类型。</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-3">
          <PickerContent
            groups={model.groups}
            filtered={model.filtered}
            search={model.search}
            type={model.type}
            selected={model.selected}
            resourcesState={resourcesState}
            onSearch={model.setSearch}
            onType={model.setType}
            onToggle={model.toggle}
            onClear={model.clear}
          />
        </DialogBody>
        <PickerFooter
          count={model.picked.length}
          onCancel={() => onOpenChange(false)}
          onConfirm={model.add}
        />
      </DialogContent>
    </Dialog>
  );
}
