import { describe, expect, it } from 'vitest';
import { publicPathHint } from './slug-preview';

describe('publicPathHint', () => {
  it('shows the prefix pattern for each resource kind without predicting a name', () => {
    expect(publicPathHint('rules', 'proxy')).toContain('/rules/proxy/rules-7k2m9q1x');
    expect(publicPathHint('rules', 'replace')).toContain(
      '/rules/replacerule/rules-replace-7k2m9q1x',
    );
    expect(publicPathHint('rules', 'toc')).toContain('/rules/tocrule/rules-toc-7k2m9q1x');
    expect(publicPathHint('tvbox_json', '')).toContain('/tvbox/tvbox-7k2m9q1x');
    expect(publicPathHint('legado_book_source', '')).toContain('/booksource/booksrc-7k2m9q1x');
    expect(publicPathHint('opml', '')).toContain('/opml/opml-7k2m9q1x');
    expect(publicPathHint('raw', '')).toContain('/raw/raw-7k2m9q1x');
  });

  it('states that the address is generated after creation and then fixed', () => {
    const text = publicPathHint('rules', 'proxy');
    expect(text).toContain('创建后自动生成');
    expect(text).toContain('随机 8 位字符，创建后固定；名称修改不会改变地址。');
  });

  it('never predicts conflict suffixes, numeric ids or tokens', () => {
    const texts = [
      publicPathHint('rules', 'proxy'),
      publicPathHint('rules', 'replace'),
      publicPathHint('rules', 'toc'),
      publicPathHint('tvbox_json', ''),
      publicPathHint('legado_book_source', ''),
      publicPathHint('opml', ''),
      publicPathHint('raw', ''),
    ];
    for (const text of texts) {
      expect(text).not.toContain('-2…-999');
      expect(text).not.toContain('<编号>');
      expect(text).not.toContain('预计公开地址');
      expect(text).not.toContain('token');
    }
  });

  it('explains that AI models have no public file path', () => {
    const text = publicPathHint('ai_model', '');
    expect(text).toContain('AI 模型');
    expect(text).toContain('网关');
    expect(text).not.toContain('token');
    expect(text).not.toContain('创建后自动生成');
  });
});
