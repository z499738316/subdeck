/*
 * 基础信息 Tab：上游连接 + 有序密钥列表 + 条件 TTS 上游配置。
 * ≥1200：连接/密钥一行；<1200：单列固定顺序。无资源级预算/旧计费/旧高级。
 */
import { hasTtsRows } from '../ai-model/tts-config';
import { ConnectionPanel } from './connection-panel';
import { KeyPanel } from './key-panel';
import { TtsConfigPanel } from './tts-config-panel';
import type { ClusterEditor } from './use-cluster-editor';

export function BasicTab({ editor }: { editor: ClusterEditor }) {
  return (
    <div data-testid="basic-tab" className="flex min-w-0 flex-col gap-4">
      <div className="grid min-w-0 grid-cols-1 gap-4 xl:grid-cols-[minmax(300px,340px)_minmax(0,1fr)] xl:items-start">
        <ConnectionPanel editor={editor} />
        <KeyPanel editor={editor} />
      </div>
      {hasTtsRows(editor.values) ? <TtsConfigPanel editor={editor} /> : null}
    </div>
  );
}
