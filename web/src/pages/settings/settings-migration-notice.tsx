import { useState } from 'react';
import { Button } from '@/components/ui/button';

export const MIGRATION_NOTICE_KEY = 'subdeck:settings:migration-notice:1.26';

function readDismissed(): boolean {
  try {
    return sessionStorage.getItem(MIGRATION_NOTICE_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * 设置页迁移提示：sessionStorage 只保存一个已关闭布尔值，不保存配置或密钥。
 */
export function SettingsMigrationNotice() {
  const [dismissed, setDismissed] = useState(readDismissed);
  if (dismissed) return null;

  const dismiss = () => {
    try {
      sessionStorage.setItem(MIGRATION_NOTICE_KEY, '1');
    } catch {
      /* 隐私模式下忽略持久化失败，本次仍关闭提示 */
    }
    setDismissed(true);
  };

  return (
    <div
      role="status"
      data-testid="settings-migration-notice"
      className="flex flex-wrap items-start justify-between gap-3 rounded-md border border-info/40 bg-info-soft px-4 py-3"
    >
      <div className="min-w-0">
        <p className="text-label font-semibold text-text">设置已迁移</p>
        <p className="mt-0.5 text-meta text-text-soft">
          新的设置页按分区组织；旧设置弹层已下线，旧链接会直接进入对应分区。此提示只在本次会话中隐藏。
        </p>
      </div>
      <Button variant="ghost" size="sm" aria-label="知道了，关闭设置迁移提示" onClick={dismiss}>
        知道了
      </Button>
    </div>
  );
}
