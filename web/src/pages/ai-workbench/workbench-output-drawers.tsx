/**
 * 产出详情抽屉挂载与「在对话中修改」预填（Phase 3 批 3，02-ui §4.2 / §4.6）：
 * 关闭抽屉用 replace 清深链参数；深链进入无入口元素时关闭后焦点回退到可见条目主体 /
 * 产出段标题 / <1200 工作台按钮；「在对话中修改」先关全部抽屉层再预填 + 引用 + 播报。
 */
import * as React from 'react';
import { OutputDetailDrawer } from './output-detail-drawer';
import { focusComposerInput } from './use-trigger-views';
import type { OutputDetail } from './use-outputs';

export interface WorkbenchOutputDrawersProps {
  outputs: {
    detailId: number | null;
    initialTab?: 'body' | 'draft';
    closeDetail(): void;
    detailEntryRef: React.RefObject<HTMLElement | null>;
  };
  urlOutputId: number | null;
  schedulerState: boolean | null;
  composer: {
    prefill(request: {
      prefix: string;
      reference: { type: string; id: string; label: string } | null;
    }): void;
  };
  announcer: { announce(text: string): void };
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
  railButtonRef: React.RefObject<HTMLButtonElement | null>;
  /** S1：关闭全部工作台抽屉层（工作台抽屉 / 触发器详情 / 产出详情 / 运行视图）。 */
  closeAll(): void;
}

/** 关闭产出抽屉后的焦点回退（02-ui §4.6.2；有入口元素时由 SideDrawer 负责）。 */
function restoreFocusAfterClose(
  outputId: number | null,
  entry: HTMLElement | null,
  railButtonRef: React.RefObject<HTMLButtonElement | null>,
): void {
  if (entry !== null) return;
  window.requestAnimationFrame(() => {
    if (window.innerWidth < 1200) {
      railButtonRef.current?.focus();
      return;
    }
    const item =
      outputId === null
        ? null
        : document.querySelector<HTMLElement>(
            `[data-testid="output-item"][data-output-id="${outputId}"]`,
          );
    if (item) {
      item.focus();
      return;
    }
    document.getElementById('rail-outputs-title')?.focus();
  });
}

export function WorkbenchOutputDrawers({
  outputs,
  urlOutputId,
  schedulerState,
  composer,
  announcer,
  inputRef,
  railButtonRef,
  closeAll,
}: WorkbenchOutputDrawersProps): React.ReactElement {
  const onAdoptDraft = React.useCallback(
    (item: OutputDetail) => {
      closeAll();
      composer.prefill({
        prefix: `采用产出「${item.title}」的取证草稿为正文：`,
        reference: { type: 'output', id: String(item.id), label: `产出「${item.title}」` },
      });
      announcer.announce(`采用产出「${item.title}」的取证草稿为正文：发送后生成提案`);
      focusComposerInput(inputRef);
    },
    [announcer, closeAll, composer, inputRef],
  );
  const onEditInChat = React.useCallback(
    (item: OutputDetail) => {
      closeAll();
      composer.prefill({
        prefix: `修改产出「${item.title}」：`,
        reference: { type: 'output', id: String(item.id), label: `产出「${item.title}」` },
      });
      announcer.announce(`修改产出「${item.title}」：发送后生成提案`);
      focusComposerInput(inputRef);
    },
    [announcer, closeAll, composer, inputRef],
  );
  return (
    <OutputDetailDrawer
      outputId={outputs.detailId}
      open={outputs.detailId !== null}
      onOpenChange={(open) => {
        if (open) return;
        const id = outputs.detailId;
        const entry = outputs.detailEntryRef.current;
        outputs.closeDetail();
        restoreFocusAfterClose(id, entry, railButtonRef);
      }}
      returnFocusRef={outputs.detailEntryRef}
      schedulerEnabled={schedulerState}
      deepLink={urlOutputId !== null && urlOutputId === outputs.detailId}
      onEditInChat={onEditInChat}
      onAdoptDraft={onAdoptDraft}
      initialTab={outputs.initialTab}
      announce={announcer.announce}
    />
  );
}
