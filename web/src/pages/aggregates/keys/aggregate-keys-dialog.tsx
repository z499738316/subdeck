/*
 * 访问密钥弹窗外壳（02 §2.3.1）：840 宽（<720 全屏），标题 + 共享面板 + footer。
 * 卡片入口与编辑器内联使用同一个密钥面板；本弹窗只负责外壳与初始焦点。
 */
import * as React from 'react';
import type { Aggregate } from '@/pages/aggregates/aggregate-types';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { AggregateKeysPanel } from './aggregate-keys-panel';

export interface AggregateKeysDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  aggregate: Aggregate | null;
}

export function AggregateKeysDialog({ open, onOpenChange, aggregate }: AggregateKeysDialogProps) {
  const titleRef = React.useRef<HTMLHeadingElement>(null);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        size="lg"
        data-testid="dialog-aggregate-keys"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          titleRef.current?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle ref={titleRef} tabIndex={-1} className="outline-none">
            访问密钥
          </DialogTitle>
          <DialogDescription className="truncate" title={aggregate?.name}>
            {aggregate?.name || '聚合'}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-4">
          {aggregate ? <AggregateKeysPanel aggregate={aggregate} mode="dialog" /> : null}
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
