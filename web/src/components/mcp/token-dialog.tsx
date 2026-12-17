import { renderTokenDialog } from './token-dialog-shell';
import { useTokenDialogState } from './token-dialog-state';
import type { McpDialogProps } from './types';

export function McpTokenDialog({ open, onOpenChange, endpoint }: McpDialogProps) {
  const state = useTokenDialogState(open, onOpenChange, endpoint);
  return renderTokenDialog(state);
}
