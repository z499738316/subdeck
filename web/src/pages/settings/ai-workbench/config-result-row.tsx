/**
 * 模型配置结果行（批次 4 收尾拆分，02-ui §8.3）：测试连接三态与保存结果提示。
 * 拆分自 model-config-panel.tsx（只挪结构，不改文案与 testid）。
 */
import * as React from 'react';

/** 测试/保存结果（idle+message 用于保存成功提示）。 */
export interface TestResult {
  state: 'idle' | 'testing' | 'ok' | 'failed';
  message: string;
}

export function ConfigResultRow({ result }: { result: TestResult }): React.ReactElement {
  return (
    <div
      className="min-h-[20px] md:col-span-2"
      role={result.state === 'failed' ? 'alert' : 'status'}
      data-testid="config-result"
    >
      {result.state === 'testing' ? <p className="text-meta text-muted">正在测试连接…</p> : null}
      {result.state === 'ok' ? <p className="text-meta text-success">{result.message}</p> : null}
      {result.state === 'failed' ? <p className="text-meta text-danger">{result.message}</p> : null}
      {result.state === 'idle' && result.message !== '' ? (
        <p className="text-meta text-muted">{result.message}</p>
      ) : null}
    </div>
  );
}
