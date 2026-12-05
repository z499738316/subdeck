import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import type { SettingsView } from '@/lib/contracts/generated';
import type { JsonObject } from '@/lib/types';
import { errorMessage } from '@/lib/errors';
import { toast } from '@/lib/toast';
import { EMPTY_AI_SETTINGS_FORM, type AiSettingsForm } from './ai-settings-model';

export interface AiSettingsNote {
  tone: 'info' | 'success' | 'error';
  text: string;
}

function formFromSettings(settings: SettingsView | null): AiSettingsForm {
  if (!settings) return { ...EMPTY_AI_SETTINGS_FORM };
  return {
    baseUrl: settings.aiBaseUrl ?? '',
    model: settings.aiModel ?? '',
    thinkingOverride: settings.aiThinkingOverride || 'none',
    thinkingMode: settings.aiThinkingMode || '',
    threshold: settings.aiThinkingMinMaxTokens || '',
  };
}

function sameForm(left: AiSettingsForm, right: AiSettingsForm): boolean {
  return (
    left.baseUrl === right.baseUrl &&
    left.model === right.model &&
    left.thinkingOverride === right.thinkingOverride &&
    left.thinkingMode === right.thinkingMode &&
    left.threshold === right.threshold
  );
}

function validateThreshold(value: string): string | null {
  const threshold = value.trim();
  if (threshold === '') return null;
  if (!/^\d+$/.test(threshold) || Number(threshold) > Number.MAX_SAFE_INTEGER) {
    return 'thinking 阈值必须是非负整数，或留空跟随 env';
  }
  return null;
}

function payloadFor(form: AiSettingsForm, key: string): JsonObject {
  const payload: JsonObject = {
    aiBaseUrl: form.baseUrl.trim(),
    aiModel: form.model.trim(),
    aiThinkingOverride: form.thinkingOverride || 'none',
    aiThinkingMode: form.thinkingMode || '',
    aiThinkingMinMaxTokens: form.threshold.trim(),
  };
  if (key) payload.aiApiKey = key;
  return payload;
}

function formDirty(keyValue: string, form: AiSettingsForm, initial: AiSettingsForm): boolean {
  return keyValue.trim().length > 0 || !sameForm(form, initial);
}

function applySavedForm(
  saved: SettingsView,
  setForm: (form: AiSettingsForm) => void,
  setInitial: (form: AiSettingsForm) => void,
  setKeyValue: (value: string) => void,
  setHasKey: (value: boolean) => void,
) {
  const next = formFromSettings(saved);
  setForm(next);
  setInitial(next);
  setKeyValue('');
  setHasKey(Boolean(saved.aiApiKeySet));
}

interface SettingsFormRuntime {
  form: AiSettingsForm;
  keyValue: string;
  saving: boolean;
  setSaving: (value: boolean) => void;
  setNote: (note: AiSettingsNote | null) => void;
  applySaved: (saved: SettingsView) => void;
  onSaved: (saved: SettingsView) => void;
}

async function persistSettings(runtime: SettingsFormRuntime, test: boolean): Promise<boolean> {
  if (runtime.saving) return false;
  const thresholdError = validateThreshold(runtime.form.threshold);
  if (thresholdError) {
    runtime.setNote({ tone: 'error', text: thresholdError });
    return false;
  }
  const key = runtime.keyValue.trim();
  if (key.length > 4096) {
    runtime.setNote({ tone: 'error', text: 'API Key 不能超过 4096 个字符' });
    return false;
  }
  runtime.setSaving(true);
  runtime.setNote({ tone: 'info', text: test ? '正在保存并测试连接…' : '正在保存…' });
  try {
    const saved = await api.saveSettings(payloadFor(runtime.form, key));
    runtime.applySaved(saved.data.settings);
    runtime.onSaved(saved.data.settings);
    toast.success('AI 设置已保存');
    if (!test) return true;
    runtime.setNote({ tone: 'info', text: '正在测试 AI 接口连接…' });
    try {
      const result = await api.testAiSettings();
      const model = String(result.data.model ?? '');
      const latency = Number(result.data.latencyMs ?? 0);
      runtime.setNote({ tone: 'success', text: `连接成功 · ${model} · ${latency} ms` });
      toast.success('AI 接口连接正常');
    } catch (error) {
      runtime.setNote({ tone: 'error', text: `连接失败：${errorMessage(error)}` });
      toast.error('AI 接口连接失败');
    }
    return false;
  } catch (error) {
    runtime.setNote({ tone: 'error', text: errorMessage(error) || '保存失败' });
    return false;
  } finally {
    runtime.setSaving(false);
  }
}

async function clearSettingsKey(runtime: SettingsFormRuntime): Promise<boolean> {
  if (runtime.saving) return false;
  runtime.setSaving(true);
  runtime.setNote({ tone: 'info', text: '正在清除 API Key…' });
  try {
    const saved = await api.saveSettings({ aiApiKey: '' });
    runtime.applySaved(saved.data.settings);
    runtime.onSaved(saved.data.settings);
    runtime.setNote({ tone: 'success', text: 'API Key 已清除' });
    toast.success('API Key 已清除');
    return true;
  } catch (error) {
    runtime.setNote({ tone: 'error', text: errorMessage(error) || '清除失败' });
    return false;
  } finally {
    runtime.setSaving(false);
  }
}

interface UseAiSettingsFormOptions {
  open: boolean;
  settings: SettingsView | null;
  onSaved: (settings: SettingsView) => void;
}

export function useAiSettingsForm({ open, settings, onSaved }: UseAiSettingsFormOptions) {
  const [form, setForm] = useState<AiSettingsForm>({ ...EMPTY_AI_SETTINGS_FORM });
  const [initial, setInitial] = useState<AiSettingsForm>({ ...EMPTY_AI_SETTINGS_FORM });
  const [keyValue, setKeyValue] = useState('');
  const [hasKey, setHasKey] = useState(false);
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<AiSettingsNote | null>(null);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  useEffect(() => {
    if (!open) return;
    const next = formFromSettings(settingsRef.current);
    setForm(next);
    setInitial(next);
    setKeyValue('');
    setHasKey(Boolean(settingsRef.current?.aiApiKeySet));
    setSaving(false);
    setNote(null);
  }, [open]);

  const dirty = formDirty(keyValue, form, initial);

  function setField(field: keyof AiSettingsForm, value: string) {
    setForm((current) => ({ ...current, [field]: value }));
    setNote(null);
  }

  function setKey(value: string) {
    setKeyValue(value);
    setNote(null);
  }

  const applySaved = (saved: SettingsView) =>
    applySavedForm(saved, setForm, setInitial, setKeyValue, setHasKey);

  const runtime: SettingsFormRuntime = {
    form,
    keyValue,
    saving,
    setSaving,
    setNote,
    applySaved,
    onSaved,
  };
  return {
    form,
    keyValue,
    hasKey,
    saving,
    note,
    dirty,
    setField,
    setKey,
    persist: (test: boolean) => persistSettings(runtime, test),
    clearKey: () => clearSettingsKey(runtime),
  };
}
