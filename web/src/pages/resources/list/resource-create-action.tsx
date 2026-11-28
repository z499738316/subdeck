import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';

/**
 * 列表页唯一的新建入口：通用页打开类型选择（8 类），类型页直接打开本类型创建。
 * 2026-11-28 用户反馈：新建只放 `+` 图标，文字进 aria-label/title；所有列表工具栏共用。
 * 空态不再出现第二个创建按钮（02-ui §5.1）。
 */
export function ResourceCreateAction({
  onClick,
  label = '新建',
  testId = 'action-new-resource',
}: {
  onClick: () => void;
  label?: string;
  testId?: string;
}) {
  return (
    <Button
      size="icon-lg"
      variant="primary"
      aria-label={label}
      title={label}
      onClick={onClick}
      data-testid={testId}
    >
      <Plus aria-hidden className="size-4" />
    </Button>
  );
}
