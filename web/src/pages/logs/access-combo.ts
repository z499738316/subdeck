import type { JsonObject } from '@/lib/types';
import type { AiAccessChannel } from './traffic-model';

function comboValue(channelKey: string, model: string): string {
  return JSON.stringify([channelKey || 'none', model || '']);
}

function parseCombo(raw: string): { channelKey: string; model: string } | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length !== 2) return null;
    return {
      channelKey: parsed[0] === 'none' ? '' : String(parsed[0] || ''),
      model: String(parsed[1] || ''),
    };
  } catch {
    return null;
  }
}

export function comboQuery(raw: string): JsonObject {
  const combo = parseCombo(raw);
  if (!combo) return {};
  const query: JsonObject = {};
  if (combo.channelKey.startsWith('id:')) {
    const id = Number(combo.channelKey.slice(3));
    if (Number.isInteger(id) && id > 0) query.resourceId = id;
  } else if (combo.channelKey.startsWith('slug:')) {
    query.resourceSlug = combo.channelKey.slice(5);
  } else if (combo.channelKey.startsWith('hist:')) query.channel = combo.channelKey.slice(5);
  else if (!combo.channelKey) query.channel = '__none__';
  if (combo.model) query.model = combo.model;
  return query;
}

export function comboOptions(items: AiAccessChannel[], selected: string) {
  const options = [{ value: '__all__', label: '全部渠道 · 全部模型' }];
  const seen = new Set<string>();
  for (const item of items) {
    const value = comboValue(item.channelKey, item.model);
    if (seen.has(value)) continue;
    seen.add(value);
    options.push({
      value,
      label: `${item.channel || '未记录渠道'} · ${item.model || '（未记录模型）'}`,
    });
  }
  if (selected && !seen.has(selected)) options.push({ value: selected, label: '已选组合' });
  return options;
}
