import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { toast } from '@/lib/toast';
import {
  holidayErrorItems,
  readHolidayCalendar,
  validateHolidayDraft,
  type HolidayCalendar,
} from './holiday-model';
import type { useHolidayJsonDraft } from './use-holiday-json-draft';

type Draft = ReturnType<typeof useHolidayJsonDraft>;

export function useHolidayJsonActions(draft: Draft, onChanged: (next: HolidayCalendar) => void) {
  const save = async () => {
    const result = validateHolidayDraft(draft.text);
    if (!result.ok) {
      draft.setErrors(result.errors);
      draft.setNote({ tone: 'error', text: result.title });
      return;
    }
    draft.setErrors([]);
    draft.setNote(null);
    draft.setSaving(true);
    try {
      const saved = readHolidayCalendar(await api.saveAiHolidays({ json: draft.text }));
      onChanged(saved);
      draft.setText(saved.json);
      draft.setDirty(false);
      const years = saved.overrides?.years ?? [];
      toast.success(
        years.length ? `节假日数据已保存（覆盖年份：${years.join('、')}）` : '节假日数据已保存',
      );
      draft.setNote({
        tone: 'success',
        text: `已于 ${new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })} 保存`,
      });
    } catch (error) {
      const items = holidayErrorItems(error);
      if (items.length) {
        draft.setErrors(items);
        draft.setNote({ tone: 'error', text: 'JSON 校验失败' });
      } else {
        draft.setNote({ tone: 'error', text: errorMessage(error) });
      }
    } finally {
      draft.setSaving(false);
    }
  };

  const reset = async () => {
    draft.setResetting(true);
    draft.setErrors([]);
    try {
      const saved = readHolidayCalendar(await api.resetAiHolidays());
      onChanged(saved);
      draft.setText(saved.json);
      draft.setDirty(false);
      draft.setNote({ tone: 'success', text: '已恢复内置节假日数据' });
      toast.success('已恢复内置节假日数据');
    } catch (error) {
      draft.setNote({ tone: 'error', text: errorMessage(error) });
    } finally {
      draft.setResetting(false);
    }
  };

  return { save, reset };
}
