import { Cpu, FileText, Layers, Package, Rss, Tv } from 'lucide-react';
import { TypePicker, type TypePickerItem } from '@/components/common/type-picker';
import type { AggregateKind } from '@/lib/api-types';

/** 聚合通用新建器 6 类（02-ui §5.2）；substore/MCP 保留类型页直达。 */
export const AGGREGATE_TYPE_ITEMS: (TypePickerItem & { kind: AggregateKind })[] = [
  {
    key: 'rules',
    kind: 'rules',
    label: '规则聚合',
    description: '合并规则资源',
    icon: Layers,
  },
  { key: 'tvbox', kind: 'tvbox', label: 'TVBox 聚合', description: '合并站点与配置', icon: Tv },
  {
    key: 'book_source',
    kind: 'book_source',
    label: '书源聚合',
    description: '合并书源 JSON',
    icon: Rss,
  },
  {
    key: 'ai',
    kind: 'ai',
    label: 'AI 聚合',
    description: '一个地址接入多类模型',
    icon: Cpu,
  },
  {
    key: 'profile',
    kind: 'profile',
    label: '整包配置',
    description: 'mihomo 整包配置',
    icon: Package,
  },
  {
    key: 'file',
    kind: 'file',
    label: '文件聚合',
    description: '发布 OPML 或 raw 文件',
    icon: FileText,
  },
];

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
