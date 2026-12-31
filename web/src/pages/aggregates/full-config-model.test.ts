import { describe, expect, it } from 'vitest';
import {
  FULL_CONFIG_CLIENTS,
  clientLabel,
  firstAvailableClient,
  fullConfigClientList,
  fullConfigErrorLines,
  fullConfigLinkPath,
  fullConfigLinkRequest,
  fullConfigPayload,
  fullConfigRowErrors,
  fullConfigRowsFromConfig,
  fullConfigSummaryText,
  fullConfigUnknownCount,
  fullConfigValidationErrors,
  nextFullConfigRowId,
  setRowClient,
  validateFullConfigUrl,
  type FullConfigClient,
  type FullConfigTemplateRow,
} from './full-config-model';

function row(id: string, client: FullConfigClient, url: string): FullConfigTemplateRow {
  return { id, client, url };
}

describe('完整配置客户端常量', () => {
  it('六客户端固定顺序与文案', () => {
    expect(FULL_CONFIG_CLIENTS.map((item) => [item.id, item.label])).toEqual([
      ['mihomo', 'Clash / mihomo'],
      ['loon', 'Loon'],
      ['surge', 'Surge'],
      ['singbox', 'sing-box'],
      ['shadowrocket', 'Shadowrocket'],
      ['quantumultx', 'Quantumult X'],
    ]);
    expect(clientLabel('quantumultx')).toBe('Quantumult X');
    expect(clientLabel('shadowrocket')).toBe('Shadowrocket');
  });
});

describe('回显与未知键计数', () => {
  it('按固定顺序回读，忽略未知键、非字符串、空串与空白串', () => {
    const rows = fullConfigRowsFromConfig({
      fullConfig: {
        templates: {
          quantumultx: 'https://example.com/qx.conf',
          legacy: 'https://example.com/x',
          loon: 123,
          mihomo: '  ',
          surge: 'https://example.com/surge.conf',
        },
      },
    });
    expect(rows).toEqual([
      { id: 'row-surge', client: 'surge', url: 'https://example.com/surge.conf' },
      { id: 'row-quantumultx', client: 'quantumultx', url: 'https://example.com/qx.conf' },
    ]);
  });

  it('结构缺失或异常时回显空数组', () => {
    for (const config of [null, undefined, {}, { fullConfig: null }, { fullConfig: [] }]) {
      expect(fullConfigRowsFromConfig(config)).toEqual([]);
    }
    expect(fullConfigRowsFromConfig({ fullConfig: { templates: ['x'] } })).toEqual([]);
  });

  it('统计六个合法 id 之外的模板键', () => {
    expect(fullConfigUnknownCount({ fullConfig: { templates: { clash: 'a', loon: 'b' } } })).toBe(
      1,
    );
    expect(
      fullConfigUnknownCount({ fullConfig: { templates: { a: 1, b: 2, c: 3, mihomo: 'x' } } }),
    ).toBe(3);
    expect(fullConfigUnknownCount({ fullConfig: { templates: { mihomo: 'x', loon: '' } } })).toBe(
      0,
    );
    expect(fullConfigUnknownCount(null)).toBe(0);
  });
});

describe('validateFullConfigUrl 合法输入', () => {
  it('接受 /raw/<slug>、可选 token 与 http(s) 地址', () => {
    const valid = [
      '',
      '   ',
      '/raw/file-demo',
      '/raw/file-demo?token=abc',
      '/raw/a_b-C_1',
      'http://example.com/template.yaml',
      'HTTPS://Example.com:8443/path?x=1',
      'https://example.com/a?token=synthetic',
      `https://example.com/${'a'.repeat(2048 - 'https://example.com/'.length)}`,
    ];
    for (const input of valid) expect(validateFullConfigUrl(input), input).toBe('');
  });
});

describe('validateFullConfigUrl 错误文案矩阵', () => {
  const long = `https://example.com/${'a'.repeat(2049)}`;
  const cases: Array<[string, string]> = [
    ['/raw/a\u0000b', '不能包含控制字符'],
    ['/raw/a\nb', '不能包含控制字符'],
    ['https://example.com/a\u007fb', '不能包含控制字符'],
    ['/raw/a b', '不能包含空白字符'],
    ['https://example.com/a b', '不能包含空白字符'],
    [long, '地址过长（最多 2048 个字符）'],
    ['/raw/a#frag', '地址不能包含 # 片段'],
    ['/raw/', '仅支持 /raw/<slug>（可带 ?token=）'],
    ['/raw/a/b', '仅支持 /raw/<slug>（可带 ?token=）'],
    ['/raw/a.b', '仅支持 /raw/<slug>（可带 ?token=）'],
    ['/raw/..', '仅支持 /raw/<slug>（可带 ?token=）'],
    ['/raw/a?x=1', '/raw 地址只允许带 token 参数'],
    ['/raw/a?token=', '/raw 地址只允许带 token 参数'],
    ['/raw/a?token=a&token=b', '/raw 地址只允许带 token 参数'],
    ['/raw/a?token=a?b', '/raw 地址只允许带 token 参数'],
    ['https://example.com/#frag', '地址不能包含 # 片段'],
    ['http://', '地址格式无效'],
    ['http://[::1', '地址格式无效'],
    ['https://user@example.com/a', '外部地址不能包含账号密码'],
    ['https://user:pass@example.com/a', '外部地址不能包含账号密码'],
    ['ftp://example.com/a', '仅支持 /raw/<slug> 或 http(s):// 地址'],
    ['file:///etc/passwd', '仅支持 /raw/<slug> 或 http(s):// 地址'],
    ['data:text/plain,x', '仅支持 /raw/<slug> 或 http(s):// 地址'],
    ['example.com', '仅支持 /raw/<slug> 或 http(s):// 地址'],
  ];

  it('逐项命中对应文案', () => {
    for (const [input, expected] of cases) {
      expect(validateFullConfigUrl(input), JSON.stringify(input)).toBe(expected);
    }
  });

  it('错误文案不回显 URL 或 token 原文', () => {
    const urls = [
      'https://user:secret-token@example.com/a',
      '/raw/a?token=secret-token&x=1',
      'ftp://secret-token.example.com',
      `https://example.com/?token=secret-token&${'a'.repeat(2100)}`,
    ];
    for (const input of urls) {
      expect(validateFullConfigUrl(input)).not.toContain('secret-token');
    }
  });
});

describe('行错误与校验列表', () => {
  it('按行 id 返回错误，空 URL 忽略；校验列表带客户端 label', () => {
    const rows = [
      row('r1', 'mihomo', '/raw/file-a'),
      row('r2', 'loon', 'ftp://x'),
      row('r3', 'surge', '   '),
      row('r4', 'quantumultx', 'https://user:pw@example.com/a'),
    ];
    expect(fullConfigRowErrors(rows)).toEqual({
      r2: '仅支持 /raw/<slug> 或 http(s):// 地址',
      r4: '外部地址不能包含账号密码',
    });
    expect(fullConfigValidationErrors(rows)).toEqual([
      'Loon：仅支持 /raw/<slug> 或 http(s):// 地址',
      'Quantumult X：外部地址不能包含账号密码',
    ]);
  });

  it('后端行错误列表按固定客户端顺序，忽略未知键', () => {
    expect(fullConfigErrorLines({ loon: '错误二', bogus: '忽略', mihomo: '错误一' })).toEqual([
      'Clash / mihomo：错误一',
      'Loon：错误二',
    ]);
    expect(fullConfigErrorLines({})).toEqual([]);
  });
});

describe('fullConfigPayload 提交形状', () => {
  it('固定顺序、trim、丢弃空 URL、未知与重复；空时仍返回 templates 对象', () => {
    expect(fullConfigPayload([])).toEqual({ templates: {} });
    expect(fullConfigPayload([row('a', 'mihomo', '   ')])).toEqual({ templates: {} });
    const rows = [
      row('r1', 'quantumultx', '  https://example.com/qx  '),
      row('r2', 'loon', ''),
      row('r3', 'mihomo', '/raw/file-a?token=t'),
      row('r4', 'mihomo', 'https://example.com/dup'),
      row('r5', 'bogus' as FullConfigClient, 'https://example.com/bogus'),
    ];
    expect(fullConfigPayload(rows)).toEqual({
      templates: {
        mihomo: '/raw/file-a?token=t',
        quantumultx: 'https://example.com/qx',
      },
    });
    expect(Object.keys(fullConfigPayload(rows).templates)).toEqual(['mihomo', 'quantumultx']);
  });
});

describe('摘要与客户端列表', () => {
  it('空态、2 项与超过 3 项摘要', () => {
    expect(fullConfigSummaryText([])).toBe('未配置完整配置模板');
    expect(fullConfigSummaryText([row('a', 'loon', '  ')])).toBe('未配置完整配置模板');
    expect(
      fullConfigSummaryText([
        row('a', 'loon', 'https://example.com/l'),
        row('b', 'mihomo', '/raw/a'),
      ]),
    ).toBe('2 个客户端：Clash / mihomo、Loon');
    const many = FULL_CONFIG_CLIENTS.map((client) =>
      row(client.id, client.id, `/raw/file-${client.id}`),
    );
    expect(fullConfigSummaryText(many)).toBe('6 个客户端：Clash / mihomo、Loon、Surge 等 6 个');
    expect(fullConfigSummaryText(many.slice(0, 3))).toBe('3 个客户端：Clash / mihomo、Loon、Surge');
  });

  it('fullConfigClientList 固定顺序并忽略未知、非字符串与空串', () => {
    const list = fullConfigClientList({
      fullConfig: {
        templates: {
          quantumultx: 'https://example.com/qx',
          unknown: 'x',
          loon: '',
          surge: 5,
          mihomo: '/raw/file-a',
        },
      },
    });
    expect(list).toEqual([
      { id: 'mihomo', label: 'Clash / mihomo' },
      { id: 'quantumultx', label: 'Quantumult X' },
    ]);
    expect(fullConfigClientList({})).toEqual([]);
  });

  it('链接请求只含 full 单字段且引用稳定；链接路径含 full=1 与 target', () => {
    const request = fullConfigLinkRequest('quantumultx');
    expect(request).toEqual({ full: 'quantumultx' });
    expect(Object.keys(request)).toEqual(['full']);
    expect(fullConfigLinkRequest('quantumultx')).toBe(request);
    expect(fullConfigLinkPath('/sub/demo', 'mihomo')).toBe('/sub/demo?full=1&target=mihomo');
  });
});

describe('行客户端切换与行工具', () => {
  it('setRowClient 只改目标行；重复客户端与未知行号忽略变更', () => {
    const rows = [row('r1', 'mihomo', 'https://example.com/a'), row('r2', 'loon', '')];
    const changed = setRowClient(rows, 'r1', 'surge');
    expect(changed.map((item) => item.client)).toEqual(['surge', 'loon']);
    expect(rows[0].client).toBe('mihomo');
    expect(setRowClient(rows, 'r1', 'loon')).toBe(rows);
    expect(setRowClient(rows, 'r1', 'mihomo')).toBe(rows);
    expect(setRowClient(rows, 'missing', 'surge')).toBe(rows);
  });

  it('首个可用客户端与新行 id 生成', () => {
    expect(firstAvailableClient([])).toBe('mihomo');
    expect(
      firstAvailableClient([
        row('r1', 'mihomo', ''),
        row('r2', 'loon', ''),
        row('r3', 'surge', ''),
      ]),
    ).toBe('singbox');
    expect(firstAvailableClient(FULL_CONFIG_CLIENTS.map((c) => row(c.id, c.id, '')))).toBeNull();
    expect(nextFullConfigRowId([])).toBe('row-1');
    expect(nextFullConfigRowId([row('row-1', 'mihomo', '')])).toBe('row-2');
    expect(nextFullConfigRowId([row('row-1', 'mihomo', ''), row('x', 'loon', '')])).toBe('row-3');
  });
});
