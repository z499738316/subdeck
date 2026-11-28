import { Button } from '@/components/ui/button';
import type { PublicBaseNote } from './use-public-base-save';

export function PublicBaseActions({ note, saving }: { note: PublicBaseNote; saving: boolean }) {
  return (
    <>
      {note ? (
        <p
          role={note.tone === 'error' ? 'alert' : 'status'}
          data-testid="public-base-note"
          className={
            note.tone === 'error'
              ? 'text-meta text-danger'
              : note.tone === 'success'
                ? 'text-meta text-success'
                : 'text-meta text-muted'
          }
        >
          {note.text}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="submit"
          variant="primary"
          size="lg"
          loading={saving}
          data-testid="action-save-public-base"
        >
          保存
        </Button>
        <span className="text-meta text-dim">修改后只影响之后生成的链接。</span>
      </div>
    </>
  );
}
