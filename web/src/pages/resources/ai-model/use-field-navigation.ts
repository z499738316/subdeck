import { useCallback } from 'react';
import type { useForm } from 'react-hook-form';
import type { SectionKey } from './constants';
import type { AiModelFormValues } from './schema';
import { fieldKeyForPath, sectionForField } from './error-map';

export function useFieldNavigation(
  form: ReturnType<typeof useForm<AiModelFormValues>>,
  section: SectionKey,
  setSection: (value: SectionKey) => void,
): (path: string) => void {
  return useCallback(
    (path: string) => {
      const nextSection = sectionForField(path);
      if (nextSection !== section) setSection(nextSection);
      const key = fieldKeyForPath(path);
      if (!key) return;
      window.setTimeout(() => {
        form.setFocus(key, { shouldSelect: true });
      }, 0);
    },
    [form, section, setSection],
  );
}
