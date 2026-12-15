/*
 * AI 集群编辑器的导航状态：URL Tab、模型/映射筛选、设置 Dialog、错误定位。
 * 与保存/抽屉逻辑解耦，便于单文件行数与函数规模达标。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useEnumParam } from '@/hooks/use-url-state';
import type { AiModelFormValues } from '../ai-model/schema';
import { clusterTargetForPath } from './cluster-errors';
import { filterRowIndexes } from './row-view';
import { CLUSTER_TABS, type ClusterTab, type ModelFilterState } from './types';
import type { ModelDrawer } from './model-drawer-types';

const EMPTY_FILTER: ModelFilterState = { query: '', type: 'all', enabled: 'all' };

/** dirty 时内存优先，避免切 Tab 触发未保存离开守卫；不 dirty 时回写 URL。 */
export function useClusterTab(dirty: boolean): [ClusterTab, (tab: ClusterTab) => void] {
  const [param, setParam] = useEnumParam<ClusterTab>('tab', CLUSTER_TABS, 'models', {
    replace: true,
  });
  const [tab, setTabState] = useState<ClusterTab>(param);
  const lastParam = useRef(param);
  const fromUrl = useRef(false);
  useEffect(() => {
    if (lastParam.current === param) return;
    // 外部 URL 变化（深链/前进后退）：同步到内存，并让下一次回写跳过，
    // 避免同一次提交里用旧 tab 把 URL 又改回去。
    lastParam.current = param;
    fromUrl.current = true;
    setTabState(param);
  }, [param]);
  useEffect(() => {
    if (dirty || param === tab) {
      fromUrl.current = false;
      return;
    }
    if (fromUrl.current) {
      fromUrl.current = false;
      return;
    }
    setParam(tab);
  }, [dirty, param, tab, setParam]);
  return [tab, useCallback((value: ClusterTab) => setTabState(value), [])];
}

export function useClusterFilters(values: AiModelFormValues) {
  const [modelFilter, setModelFilter] = useState<ModelFilterState>(EMPTY_FILTER);
  const [mappingQuery, setMappingQuery] = useState('');
  const clearModelFilter = useCallback(() => setModelFilter(EMPTY_FILTER), []);
  const clearMappingQuery = useCallback(() => setMappingQuery(''), []);
  const visibleRowIndexes = useMemo(
    () => filterRowIndexes(values, modelFilter),
    [modelFilter, values],
  );
  return {
    modelFilter,
    setModelFilter,
    clearModelFilter,
    visibleRowIndexes,
    mappingQuery,
    setMappingQuery,
    clearMappingQuery,
  };
}

export function useClusterDialogs() {
  const [settingsOpen, setSettingsOpen] = useState(false);
  return {
    settingsOpen,
    openSettings: useCallback(() => setSettingsOpen(true), []),
    closeSettings: useCallback(() => setSettingsOpen(false), []),
  };
}

function focusSelector(selector: string): void {
  let attempts = 0;
  const tryFocus = (): void => {
    const element = document.querySelector<HTMLElement>(selector);
    if (!element) {
      attempts += 1;
      if (attempts < 30) window.setTimeout(tryFocus, 10);
      return;
    }
    element.scrollIntoView({ block: 'nearest' });
    element.focus();
  };
  window.setTimeout(tryFocus, 0);
}

function focusTestId(testId: string): void {
  focusSelector(`[data-testid="${testId}"]`);
}

interface NavigationInput {
  setTab: (tab: ClusterTab) => void;
  drawer: ModelDrawer;
  filters: ReturnType<typeof useClusterFilters>;
  dialogs: ReturnType<typeof useClusterDialogs>;
}

/** 服务端/客户端错误路径 → 切 Tab、清筛选/搜索、开抽屉/设置并聚焦。 */
export function useClusterNavigation(input: NavigationInput): (path: string) => void {
  const { setTab, drawer, filters, dialogs } = input;
  return useCallback(
    (path: string) => {
      const target = clusterTargetForPath(path);
      setTab(target.tab);
      if (target.tab === 'mappings') {
        filters.clearMappingQuery();
        const selector =
          target.modelIndex === undefined
            ? '[data-testid="mapping-add-original"]'
            : `[data-model-index="${target.modelIndex}"][data-mapping-index="${
                target.mappingIndex ?? 0
              }"] input`;
        focusSelector(selector);
        return;
      }
      if (target.settings) {
        dialogs.openSettings();
        focusSelector(`[data-cluster-settings-field="${path}"]`);
        return;
      }
      if (target.connection) {
        focusSelector(`[data-connection-field="${path}"]`);
        return;
      }
      if (target.ttsField) {
        const field = /^[A-Za-z0-9_-]+$/.test(target.ttsField) ? target.ttsField : '';
        focusSelector(field ? `#tts-field-${field}` : '[data-testid="tts-config-panel"]');
        return;
      }
      if (target.drawer) {
        filters.clearModelFilter();
        filters.clearMappingQuery();
        drawer.open(target.drawer);
        return;
      }
      if (target.focus === 'model-add') {
        filters.clearModelFilter();
        focusTestId('model-add');
        return;
      }
      if (target.focus) {
        focusTestId(target.focus);
        return;
      }
    },
    [dialogs, drawer, filters, setTab],
  );
}
