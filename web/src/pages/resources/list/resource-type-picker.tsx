import { TypePicker } from '@/components/common/type-picker';
import { RESOURCE_TYPE_ITEMS, type ResourceCreateKey } from './resource-type-picker-items';

export function ResourceTypePicker({
  open,
  onOpenChange,
  onSelect,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelect: (key: ResourceCreateKey) => void;
}) {
  return (
    <TypePicker
      open={open}
      onOpenChange={onOpenChange}
      title="新建资源"
      description="选择类型后创建；类型创建后不可更改。"
      items={RESOURCE_TYPE_ITEMS}
      onSelect={(key) => onSelect(key as ResourceCreateKey)}
    />
  );
}
