/**
 * 抽屉开关状态 hook（批次 4 收尾拆分，02-ui §6.1/§6.8）：待审批/历史对话/工作台
 * 三个抽屉的开关状态与触发按钮 ref（返回焦点）。开关不进地址（瞬态界面）。
 * 拆分自 ai-workbench-page.tsx（只挪结构，不改行为）。
 */
import * as React from 'react';

export interface WorkbenchDrawersState {
  approvalsOpen: boolean;
  setApprovalsOpen(open: boolean): void;
  historyOpen: boolean;
  setHistoryOpen(open: boolean): void;
  railOpen: boolean;
  setRailOpen(open: boolean): void;
  approvalsButtonRef: React.RefObject<HTMLButtonElement | null>;
  historyButtonRef: React.RefObject<HTMLButtonElement | null>;
  railButtonRef: React.RefObject<HTMLButtonElement | null>;
  openApprovals(): void;
  openHistory(): void;
  openRail(): void;
}

export function useWorkbenchDrawers(): WorkbenchDrawersState {
  const approvalsButtonRef = React.useRef<HTMLButtonElement | null>(null);
  const historyButtonRef = React.useRef<HTMLButtonElement | null>(null);
  const railButtonRef = React.useRef<HTMLButtonElement | null>(null);
  const [approvalsOpen, setApprovalsOpen] = React.useState(false);
  const [historyOpen, setHistoryOpen] = React.useState(false);
  const [railOpen, setRailOpen] = React.useState(false);
  const openApprovals = React.useCallback(() => setApprovalsOpen(true), []);
  const openHistory = React.useCallback(() => setHistoryOpen(true), []);
  const openRail = React.useCallback(() => setRailOpen(true), []);
  return {
    approvalsOpen,
    setApprovalsOpen,
    historyOpen,
    setHistoryOpen,
    railOpen,
    setRailOpen,
    approvalsButtonRef,
    historyButtonRef,
    railButtonRef,
    openApprovals,
    openHistory,
    openRail,
  };
}
