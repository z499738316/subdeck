import { Toaster as SonnerToaster } from 'sonner';
import { useTheme } from '@/lib/theme';

export function Toaster() {
  const { resolved } = useTheme();
  return (
    <SonnerToaster
      theme={resolved}
      position="bottom-right"
      visibleToasts={3}
      closeButton
      richColors
      offset={22}
      mobileOffset={{ bottom: 72, left: 12, right: 12 }}
      toastOptions={{
        duration: 4200,
        classNames: {
          toast: 'font-sans text-body',
          description: 'text-meta',
        },
      }}
    />
  );
}
