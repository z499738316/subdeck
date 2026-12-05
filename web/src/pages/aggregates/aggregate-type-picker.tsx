import type { AggregateKind } from '@/pages/aggregates/aggregate-types';
import { TypePicker } from '@/components/common/type-picker';
import { AGGREGATE_TYPE_ITEMS } from './aggregate-type-picker-items';

export function AggregateTypePicker({
  open,
  onOpenChange,
  onSelect,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelect: (kind: AggregateKind) => void;
}) {
  return (
    <TypePicker
      open={open}
      onOpenChange={onOpenChange}
      title="新建聚合"
      description="选择类型后创建；类型创建后不可更改。"
      items={AGGREGATE_TYPE_ITEMS}
      onSelect={(key) => {
        const item = AGGREGATE_TYPE_ITEMS.find((entry) => entry.key === key);
        if (item) onSelect(item.kind);
      }}
    />
  );
}
