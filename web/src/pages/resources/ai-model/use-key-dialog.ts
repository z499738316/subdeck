import { useEffect, useState } from 'react';
import { KEY_MAX_LENGTH } from './constants';
import type { UpstreamKeyInput, UpstreamKeyItem } from './types';

const NAME_MAX = 60;

function validateKeyInput(mode: 'create' | 'edit', name: string, key: string): string | null {
  const trimmed = name.trim();
  if (!trimmed) return '名称不能为空';
  if (trimmed.length > NAME_MAX) return `名称不能超过 ${NAME_MAX} 个字符`;
  if (/\p{Cc}/u.test(trimmed)) return '名称不能包含控制字符';
  if (mode === 'create' && !key.trim()) return '新增密钥必须填写 Key';
  if (key.length > KEY_MAX_LENGTH) return `Key 不能超过 ${KEY_MAX_LENGTH} 个字符`;
  if (/\s/.test(key)) return 'Key 不能包含空白字符';
  return null;
}

export interface KeyDialogState {
  name: string;
  setName: (value: string) => void;
  key: string;
  setKey: (value: string) => void;
  visible: boolean;
  setVisible: (updater: (current: boolean) => boolean) => void;
  error: string | null;
  submit: () => Promise<void>;
  nameMax: number;
}

export function useKeyDialog(params: {
  open: boolean;
  mode: 'create' | 'edit';
  item?: UpstreamKeyItem;
  onOpenChange: (open: boolean) => void;
  onSubmit: (input: UpstreamKeyInput) => Promise<boolean>;
}): KeyDialogState {
  const { open, mode, item, onOpenChange, onSubmit } = params;
  const [name, setName] = useState('');
  const [key, setKey] = useState('');
  const [visible, setVisible] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setName(item?.name ?? '');
    setKey('');
    setVisible(false);
    setError(null);
  }, [item, open]);

  const submit = async () => {
    const message = validateKeyInput(mode, name, key);
    if (message) {
      setError(message);
      return;
    }
    setError(null);
    const ok = await onSubmit({ name: name.trim(), key: key.trim() || undefined });
    if (ok) onOpenChange(false);
  };

  return {
    name,
    setName,
    key,
    setKey,
    visible,
    setVisible,
    error,
    submit,
    nameMax: NAME_MAX,
  };
}
