import { describe, expect, it } from 'vitest';
import { publicPathPreview, slugifyPreview } from './slug-preview';

describe('slugifyPreview', () => {
  it('normalizes latin names like the backend', () => {
    expect(slugifyPreview('  My Rules v2  ')).toBe('my-rules-v2');
    expect(slugifyPreview('Café 规则')).toBe('cafe');
  });

  it('strips edge hyphens and truncates to 48 characters', () => {
    expect(slugifyPreview('---A---')).toBe('a');
    const long = slugifyPreview(`${'a'.repeat(47)}-tail`);
    expect(long).toHaveLength(47);
    expect(long.endsWith('-')).toBe(false);
    expect(slugifyPreview('a'.repeat(60))).toHaveLength(48);
  });

  it('returns an empty slug for names without latin letters or digits', () => {
    expect(slugifyPreview('中文名称')).toBe('');
    expect(slugifyPreview('   ')).toBe('');
  });
});

describe('publicPathPreview', () => {
  it('maps every kind to its public prefix and extension', () => {
    expect(publicPathPreview('rules', 'proxy', 'My Rules')).toContain('/rules/proxy/my-rules.list');
    expect(publicPathPreview('rules', 'replace', 'My Rules')).toContain(
      '/rules/replacerule/my-rules.json',
    );
    expect(publicPathPreview('rules', 'toc', 'My Rules')).toContain('/rules/tocrule/my-rules.json');
    expect(publicPathPreview('tvbox_json', '', 'My Box')).toContain('/tvbox/my-box.json');
    expect(publicPathPreview('legado_book_source', '', 'Sources')).toContain(
      '/booksource/sources.json',
    );
    expect(publicPathPreview('opml', '', 'Feeds')).toContain('/opml/feeds.xml');
    expect(publicPathPreview('raw', '', 'Config')).toContain('/raw/config.txt');
  });

  it('explains backend fallback for empty or reserved slugs', () => {
    expect(publicPathPreview('rules', 'proxy', 'rules')).toContain('rules-<编号>');
    expect(publicPathPreview('rules', 'proxy', '中文')).toContain('rules-<编号>');
    expect(publicPathPreview('raw', '', 'raw')).toContain('raw-<编号>');
  });

  it('mentions automatic conflict suffixes and never mentions token', () => {
    const text = publicPathPreview('rules', 'proxy', 'My Rules');
    expect(text).toContain('-2…-999');
    expect(text).not.toContain('token');
  });

  it('explains that AI models have no public file path', () => {
    const text = publicPathPreview('ai_model', '', 'GPT');
    expect(text).toContain('AI 模型');
    expect(text).toContain('网关');
    expect(text).not.toContain('token');
  });
});
