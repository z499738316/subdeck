import { Toaster as SonnerToaster } from 'sonner';
import { useTheme } from '@/lib/theme';

export function Toaster() {
  const { resolved } = useTheme();
  // Sonner 只接受 light/dark/system；本项目 resolved 只有 light/dark。
  const sonnerTheme = resolved === 'light' ? 'light' : 'dark';
  return (
    <SonnerToaster
      theme={sonnerTheme}
      position="bottom-right"
      visibleToasts={3}
      closeButton
      richColors
      offset={{ bottom: 'var(--toast-offset)' }}
      mobileOffset={{ bottom: 'var(--toast-offset)', left: 12, right: 12 }}
      toastOptions={{
        duration: 4200,
        classNames: {
          toast: 'font-sans text-label !rounded-md !shadow-pop',
          description: 'text-hint',
        },
      }}
    />
  );
}
