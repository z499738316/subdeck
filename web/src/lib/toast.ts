import { toast as sonnerToast } from 'sonner';

export type ToastTone = 'success' | 'info' | 'warn' | 'error';

const lastByMessage = new Map<string, number>();

function shouldSkip(message: string): boolean {
  const now = Date.now();
  const last = lastByMessage.get(message) ?? 0;
  if (now - last < 1500) return true;
  lastByMessage.set(message, now);
  return false;
}

function show(tone: ToastTone, message: string, description?: string, duration?: number) {
  if (shouldSkip(message)) return;
  const options = { description, duration };
  if (tone === 'success') sonnerToast.success(message, options);
  else if (tone === 'info') sonnerToast.info(message, options);
  else if (tone === 'warn') sonnerToast.warning(message, options);
  else sonnerToast.error(message, options);
}

export const toast = {
  success: (message: string, description?: string) => show('success', message, description, 4200),
  info: (message: string, description?: string) => show('info', message, description, 4200),
  warn: (message: string, description?: string) => show('warn', message, description, 6000),
  error: (message: string, description?: string) => show('error', message, description, 7000),
  dismissAll: () => sonnerToast.dismiss(),
};
