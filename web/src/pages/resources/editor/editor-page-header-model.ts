import { BookOpen, Cpu, FileCode2, FileText, Rss, Tv, type LucideIcon } from 'lucide-react';
import type { ResourceView } from '@/lib/contracts/generated';
import type { IconPodKind } from '@/components/common/icon-pod';

const EDITOR_ICON: Record<string, { icon: LucideIcon; kind: IconPodKind }> = {
  rules: { icon: FileCode2, kind: 'rules' },
  tvbox_json: { icon: Tv, kind: 'tvbox' },
  legado_book_source: { icon: BookOpen, kind: 'book-source' },
  opml: { icon: Rss, kind: 'file' },
  raw: { icon: FileText, kind: 'file' },
  ai_model: { icon: Cpu, kind: 'ai' },
};

export function editorIconFor(resource: ResourceView) {
  return EDITOR_ICON[resource.kind] ?? { icon: FileText, kind: 'generic' as const };
}
