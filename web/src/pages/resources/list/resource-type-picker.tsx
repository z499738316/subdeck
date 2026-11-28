import { BookOpen, Cpu, FileCode2, FileText, RadioTower, Rss, Server, Tv } from 'lucide-react';
import { TypePicker, type TypePickerItem } from '@/components/common/type-picker';

export const RESOURCE_TYPE_KEYS = [
  'rules',
  'tvbox_json',
  'legado_book_source',
  'opml',
  'raw',
  'ai_model',
  'mcp',
  'subscriptions',
] as const;

export type ResourceCreateKey = (typeof RESOURCE_TYPE_KEYS)[number];

/** 资源 8 类入口（02-ui §5.2）；顺序固定，不因上次选择预选。 */
export const RESOURCE_TYPE_ITEMS: (TypePickerItem & { key: ResourceCreateKey })[] = [
  { key: 'rules', label: '规则', description: '代理、净化或目录规则', icon: FileCode2 },
  { key: 'tvbox_json', label: 'TVBox', description: '站点与直播配置', icon: Tv },
  { key: 'legado_book_source', label: '书源', description: 'Legado 书源 JSON', icon: BookOpen },
  { key: 'opml', label: 'OPML', description: 'RSS 与播客清单', icon: Rss },
  { key: 'raw', label: '通用', description: '纯文本或 raw 内容', icon: FileText },
  { key: 'ai_model', label: 'AI 模型', description: '上游模型、端点与密钥', icon: Cpu },
  { key: 'mcp', label: 'MCP', description: 'stdio 或远程 MCP 服务', icon: Server },
  { key: 'subscriptions', label: '代理订阅', description: 'Sub-Store 订阅集合', icon: RadioTower },
];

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
