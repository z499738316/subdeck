import type { ReactNode } from 'react';

/**
 * 1b 编辑器消息区（02-ui §3.1.3）：固定在页头下、导航上。
 * 草稿横幅/一次性链接/校验摘要/保存错误都从这里统一进入，位置一致。
 */
export function ResourceEditorMessages({
  children,
  testId = 'resource-editor-messages',
}: {
  children: ReactNode;
  testId?: string;
}) {
  return (
    <div className="mb-3 flex min-w-0 flex-col gap-2" data-testid={testId}>
      {children}
    </div>
  );
}
