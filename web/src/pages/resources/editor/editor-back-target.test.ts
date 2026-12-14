import { describe, expect, it } from 'vitest';
import type { ResourceView } from '@/lib/contracts/generated';
import { editorBackTarget } from './editor-back-target';

type Target = Pick<ResourceView, 'kind' | 'ruleType'>;

function target(kind: string, ruleType?: string): Target {
  return { kind, ruleType } as Target;
}

describe('editorBackTarget', () => {
  it('规则按 ruleType 回三个规则类型页', () => {
    expect(editorBackTarget(target('rules', 'proxy'))).toBe('/rules/proxy');
    expect(editorBackTarget(target('rules', 'replace'))).toBe('/rules/replace');
    expect(editorBackTarget(target('rules', 'toc'))).toBe('/rules/toc');
  });

  it('TVBox / 书源 / OPML / 通用 / AI 模型回各自类型页', () => {
    expect(editorBackTarget(target('tvbox_json'))).toBe('/tvbox');
    expect(editorBackTarget(target('legado_book_source'))).toBe('/booksources');
    expect(editorBackTarget(target('opml'))).toBe('/opml');
    expect(editorBackTarget(target('raw'))).toBe('/generic');
    expect(editorBackTarget(target('ai_model'))).toBe('/ai-models');
  });

  it('规则无 ruleType 或未知 ruleType 回 /rules；未知 kind 回 /', () => {
    expect(editorBackTarget(target('rules'))).toBe('/rules');
    expect(editorBackTarget(target('rules', 'unknown'))).toBe('/rules');
    expect(editorBackTarget(target('unknown-kind'))).toBe('/');
  });
});
