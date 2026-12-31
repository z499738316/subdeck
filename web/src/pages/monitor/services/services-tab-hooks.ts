import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from 'react';
import type { MonitorItem, MonitorMutationInput } from '../monitor-types';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { toast } from '@/lib/toast';
import { MONITOR_LIMIT } from './service-form-model';
import { filterMonitors, groupNames, isFilterActive, sortMonitors } from './services-model';
import { useServicesSearch } from './services-url-state';
import { useInvalidateMonitors, useMonitors } from './use-monitor-data';

export function useServicesQuery(active: boolean) {
  const { filters, eventId, patch, clearFilters } = useServicesSearch();
  const monitorsQuery = useMonitors(active);
  const invalidateMonitors = useInvalidateMonitors();
  const monitors = monitorsQuery.monitors;
  const total = monitorsQuery.summary?.total ?? monitors.length;
  const visible = useMemo(
    () => sortMonitors(filterMonitors(monitors, filters), filters.sort),
    [monitors, filters],
  );
  const groups = useMemo(() => groupNames(monitors), [monitors]);
  const filtering = isFilterActive(filters);
  const now = Date.now();
  return {
    filters,
    eventId,
    patch,
    clearFilters,
    monitorsQuery,
    invalidateMonitors,
    monitors,
    total,
    visible,
    groups,
    filtering,
    now,
  };
}

export function useServicesDialogs(locateEventId: number | null = null) {
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<MonitorItem | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<MonitorItem | null>(null);
  const [statusOpen, setStatusOpen] = useState(false);
  const [eventsOpen, setEventsOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  // U3：地址带合法 event 进入（含前进 / 后退改参数）→ 打开既有「事件与维护」弹窗并定位。
  useEffect(() => {
    if (locateEventId !== null) setEventsOpen(true);
  }, [locateEventId]);
  const createButtonRef = useRef<HTMLButtonElement>(null);
  // 历史对话框挂在展开详情内，必须与其它对话框一起屏蔽 Esc 收起详情，
  // 否则同一 Esc 会先收起详情，再让对话框的焦点归还目标被卸载。
  const dialogsOpen = formOpen || Boolean(deleteTarget) || statusOpen || eventsOpen || historyOpen;
  const dialogsOpenRef = useRef(dialogsOpen);
  dialogsOpenRef.current = dialogsOpen;
  return {
    formOpen,
    setFormOpen,
    editing,
    setEditing,
    deleteTarget,
    setDeleteTarget,
    statusOpen,
    setStatusOpen,
    eventsOpen,
    setEventsOpen,
    historyOpen,
    setHistoryOpen,
    createButtonRef,
    dialogsOpenRef,
  };
}

export function useExpandedRow(
  monitors: MonitorItem[],
  hasData: boolean,
  dialogsOpenRef: RefObject<boolean>,
) {
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const expandButtons = useRef(new Map<number, HTMLButtonElement>());

  useEffect(() => {
    if (expandedId === null) return;
    if (hasData && !monitors.some((item) => item.id === expandedId)) {
      setExpandedId(null);
    }
  }, [expandedId, monitors, hasData]);

  useEffect(() => {
    if (expandedId === null) return;
    const onKey = (event: KeyboardEvent) => {
      // 对话框（Radix DismissableLayer）在 document capture 阶段消费 Esc 并 preventDefault，
      // 同一 Esc 不应再收起详情；dialogsOpenRef 兜底未消费 Esc 的浮层。
      if (event.key !== 'Escape' || event.defaultPrevented || dialogsOpenRef.current) return;
      const target = expandedId;
      setExpandedId(null);
      requestAnimationFrame(() => expandButtons.current.get(target)?.focus());
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [expandedId, dialogsOpenRef]);

  const registerExpandButton = useCallback((id: number, element: HTMLButtonElement | null) => {
    if (element) expandButtons.current.set(id, element);
    else expandButtons.current.delete(id);
  }, []);

  return { expandedId, setExpandedId, registerExpandButton };
}

export function useMonitorTarget() {
  const [editTarget, setEditTarget] = useState<string | null>(null);
  const [editAssertions, setEditAssertions] = useState<MonitorItem['assertions']>(null);
  const [targetLoading, setTargetLoading] = useState(false);
  const [targetError, setTargetError] = useState<string | null>(null);
  const editRequest = useRef(0);

  const loadTarget = useCallback(async (monitor: MonitorItem) => {
    const request = ++editRequest.current;
    setTargetLoading(true);
    setTargetError(null);
    setEditTarget(null);
    setEditAssertions(null);
    try {
      const [result, detail] = await Promise.all([
        api.monitorTarget(monitor.id),
        api.monitorDetail(monitor.id).catch(() => null),
      ]);
      if (request === editRequest.current) {
        setEditTarget(result.data.target);
        setEditAssertions(detail?.data.assertions ?? null);
      }
    } catch (error) {
      if (request === editRequest.current) setTargetError(errorMessage(error));
    } finally {
      if (request === editRequest.current) setTargetLoading(false);
    }
  }, []);

  const resetTarget = useCallback(() => {
    editRequest.current += 1;
    setEditTarget(null);
    setEditAssertions(null);
    setTargetError(null);
    setTargetLoading(false);
  }, []);

  return { editTarget, editAssertions, targetLoading, targetError, loadTarget, resetTarget };
}

export function useMonitorFormActions(options: {
  total: number;
  editing: MonitorItem | null;
  setEditing: Dispatch<SetStateAction<MonitorItem | null>>;
  setFormOpen: Dispatch<SetStateAction<boolean>>;
  resetTarget: () => void;
  loadTarget: (monitor: MonitorItem) => Promise<void>;
  invalidateMonitors: () => Promise<void>;
}) {
  const { total, editing, setEditing, setFormOpen, resetTarget, loadTarget, invalidateMonitors } =
    options;

  const openCreate = () => {
    if (total >= MONITOR_LIMIT) return;
    resetTarget();
    setEditing(null);
    setFormOpen(true);
  };

  const openEdit = (monitor: MonitorItem) => {
    setEditing(monitor);
    setFormOpen(true);
    void loadTarget(monitor);
  };

  const closeForm = () => {
    resetTarget();
    setFormOpen(false);
    setEditing(null);
  };

  const saveMonitor = async (input: MonitorMutationInput) => {
    if (editing) {
      // 3.0 更新契约不再接受 enabled；启停走独立端点，仅在值变化时调用。
      const { enabled, ...rest } = input;
      await api.updateMonitor(editing.id, rest);
      if (typeof enabled === 'boolean' && enabled !== editing.enabled) {
        await api.setMonitorEnabled(editing.id, enabled);
      }
    } else {
      await api.createMonitor(input);
    }
    toast.success('保存完成');
    closeForm();
    await invalidateMonitors();
  };

  return { openCreate, openEdit, closeForm, saveMonitor };
}

export function useMonitorRowActions(options: {
  monitors: MonitorItem[];
  expandedId: number | null;
  setExpandedId: Dispatch<SetStateAction<number | null>>;
  deleteTarget: MonitorItem | null;
  setDeleteTarget: Dispatch<SetStateAction<MonitorItem | null>>;
  invalidateMonitors: () => Promise<void>;
  createButtonRef: RefObject<HTMLButtonElement | null>;
}) {
  const {
    monitors,
    expandedId,
    setExpandedId,
    deleteTarget,
    setDeleteTarget,
    invalidateMonitors,
    createButtonRef,
  } = options;

  const togglePause = async (monitor: MonitorItem) => {
    try {
      const enable = monitor.status === 'paused';
      await api.setMonitorEnabled(monitor.id, enable);
      toast.success(enable ? '恢复完成' : '暂停完成');
      await invalidateMonitors();
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };

  const toggleExpanded = (monitor: MonitorItem) => {
    setExpandedId((current) => (current === monitor.id ? null : monitor.id));
  };

  const confirmDelete = async (name: string) => {
    if (!deleteTarget) return;
    const id = deleteTarget.id;
    const wasLast = monitors.length <= 1;
    await api.deleteMonitor(id, name);
    toast.success('删除完成');
    setDeleteTarget(null);
    if (expandedId === id) setExpandedId(null);
    await invalidateMonitors();
    if (wasLast) requestAnimationFrame(() => createButtonRef.current?.focus());
  };

  return { togglePause, toggleExpanded, confirmDelete };
}

export type ServicesQuery = ReturnType<typeof useServicesQuery>;
export type ServicesDialogsState = ReturnType<typeof useServicesDialogs>;
export type MonitorTargetState = ReturnType<typeof useMonitorTarget>;
export type MonitorFormActions = ReturnType<typeof useMonitorFormActions>;
export type MonitorRowActions = ReturnType<typeof useMonitorRowActions>;
