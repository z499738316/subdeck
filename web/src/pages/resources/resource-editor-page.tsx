import { EditorPageView } from './editor/editor-page-view';
import { useEditorPage, useSaveShortcut } from './editor/hooks/use-editor-page';
import type { ResourceEditorPageProps } from './types';

export default function ResourceEditorPage({ resource, reload }: ResourceEditorPageProps) {
  const page = useEditorPage(resource, reload);
  useSaveShortcut(page.save);
  return <EditorPageView resource={resource} reload={reload} page={page} />;
}
