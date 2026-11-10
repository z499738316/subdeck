import { useEffect, useState } from 'react';
import { holidayJsonBytes, type HolidayCalendar, type HolidayErrorItem } from './holiday-model';

export type HolidayJsonNote = { tone: 'success' | 'error'; text: string } | null;

export function useHolidayJsonDraft(calendar: HolidayCalendar) {
  const [text, setText] = useState(calendar.json);
  const [dirty, setDirty] = useState(false);
  const [errors, setErrors] = useState<HolidayErrorItem[]>([]);
  const [note, setNote] = useState<HolidayJsonNote>(null);
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);

  useEffect(() => {
    if (!dirty) setText(calendar.json);
  }, [calendar.json, dirty]);

  const update = (next: string) => {
    setText(next);
    setDirty(true);
    setErrors([]);
    setNote(null);
  };

  return {
    text,
    setText,
    dirty,
    setDirty,
    errors,
    setErrors,
    note,
    setNote,
    saving,
    setSaving,
    resetting,
    setResetting,
    confirmReset,
    setConfirmReset,
    bytes: holidayJsonBytes(text),
    busy: saving || resetting,
    update,
  };
}
