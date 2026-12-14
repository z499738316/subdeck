import { Cpu, FileText, Layers, Package, Rss, Tv } from 'lucide-react';
import type { TypePickerItem } from '@/components/common/type-picker';
import type { AggregateKind } from '@/pages/aggregates/aggregate-types';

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
