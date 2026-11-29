import { useSyncExternalStore } from 'react';

/** 会话内壳状态：仅侧栏开合；刷新即重建，不写 localStorage。 */
export type SidebarMode = 'expanded' | 'rail';

interface ShellSnapshot {
  sidebar: SidebarMode;
}

let sidebar: SidebarMode = 'expanded';
let snapshot: ShellSnapshot = { sidebar };
const listeners = new Set<() => void>();

function publish(): void {
  snapshot = { sidebar };
  for (const listener of listeners) listener();
}

export function subscribeShell(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getShellSnapshot(): ShellSnapshot {
  return snapshot;
}

export function useShellStore(): ShellSnapshot {
  return useSyncExternalStore(subscribeShell, getShellSnapshot, getShellSnapshot);
}

export function setSidebar(mode: SidebarMode): void {
  if (sidebar === mode) return;
  sidebar = mode;
  publish();
}

export function toggleSidebar(): void {
  setSidebar(sidebar === 'expanded' ? 'rail' : 'expanded');
}
