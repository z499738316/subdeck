import { describe, expect, it } from 'vitest';
import {
  PLUGIN_IFRAME_SANDBOX,
  buildPluginUiUrl,
  encodePluginUiPath,
  generateHandshakeNonce,
  initMessage,
  isTrustedPluginMessageEvent,
  normalizeBasePath,
  parsePluginMessage,
  themeMessage,
  tokenMessage,
} from './plugin-iframe';

describe('plugin iframe 协议与 URL', () => {
  it('sandbox 无 allow-same-origin / top-navigation / popups', () => {
    expect(PLUGIN_IFRAME_SANDBOX).toBe('allow-scripts allow-forms allow-modals allow-downloads');
    expect(PLUGIN_IFRAME_SANDBOX).not.toContain('allow-same-origin');
    expect(PLUGIN_IFRAME_SANDBOX).not.toContain('allow-top-navigation');
    expect(PLUGIN_IFRAME_SANDBOX).not.toContain('allow-popups');
  });

  it('构造页面 URL：basePath/entry 编码、query 含主题语言插件与 embedded，不含 token', () => {
    expect(normalizeBasePath('/deck/')).toBe('/deck');
    expect(normalizeBasePath('/')).toBe('');
    expect(encodePluginUiPath('ui/my page.html')).toBe('ui/my%20page.html');
    const url = buildPluginUiUrl({
      basePath: '/deck',
      pluginId: 'demo',
      entry: 'ui/index.html',
      theme: 'dark',
      lang: 'zh-CN',
      nonce: '0123456789abcdef0123456789abcdef',
    });
    expect(url.startsWith('/deck/plugin-ui/demo/ui/index.html?')).toBe(true);
    const query = new URLSearchParams(url.split('?')[1]);
    expect(query.get('theme')).toBe('dark');
    expect(query.get('lang')).toBe('zh-CN');
    expect(query.get('pluginId')).toBe('demo');
    expect(query.get('basePath')).toBe('/deck');
    expect(query.get('embedded')).toBe('1');
    expect(query.get('nonce')).toBe('0123456789abcdef0123456789abcdef');
    expect(url.toLowerCase()).not.toContain('token');
  });

  it('握手 nonce 为安全随机 32 位十六进制且每次不同', () => {
    const first = generateHandshakeNonce();
    const second = generateHandshakeNonce();
    expect(first).toMatch(/^[0-9a-f]{32}$/);
    expect(second).toMatch(/^[0-9a-f]{32}$/);
    expect(first).not.toBe(second);
  });
});

const NONCE = '0123456789abcdef0123456789abcdef';
const SESSION = 'fedcba9876543210fedcba9876543210';

it('postMessage 构造：init 携带 sessionKey、theme/token 形状固定', () => {
  expect(
    initMessage({
      theme: 'light',
      lang: 'zh-CN',
      pluginId: 'p',
      basePath: '',
      embedded: true,
      sessionKey: SESSION,
    }),
  ).toEqual({
    source: 'subdeck',
    type: 'subdeck:init',
    payload: {
      theme: 'light',
      lang: 'zh-CN',
      pluginId: 'p',
      basePath: '',
      embedded: true,
      sessionKey: SESSION,
    },
  });
  expect(themeMessage('dark')).toEqual({
    source: 'subdeck',
    type: 'subdeck:theme',
    payload: { theme: 'dark' },
  });
  expect(tokenMessage('t', 'exp')).toEqual({
    source: 'subdeck',
    type: 'subdeck:token',
    payload: { token: 't', expiresAt: 'exp' },
  });
});

it('插件消息解析：ready 仅需 nonce；token/theme-request 必须携带合法 sessionKey', () => {
  expect(parsePluginMessage({ source: 'plugin', type: 'subdeck:ready', nonce: NONCE })).toEqual({
    type: 'subdeck:ready',
    nonce: NONCE,
  });
  expect(
    parsePluginMessage({
      source: 'plugin',
      type: 'subdeck:token-request',
      nonce: NONCE,
      sessionKey: SESSION,
    }),
  ).toEqual({ type: 'subdeck:token-request', nonce: NONCE, sessionKey: SESSION });
  expect(
    parsePluginMessage({
      source: 'plugin',
      type: 'subdeck:theme-request',
      nonce: NONCE,
      sessionKey: SESSION,
    }),
  ).toEqual({ type: 'subdeck:theme-request', nonce: NONCE, sessionKey: SESSION });
});

it('插件消息解析拒绝非法来源/类型/缺字段/短 nonce/sessionKey', () => {
  expect(parsePluginMessage({ source: 'plugin', type: 'subdeck:ready' })).toBeNull();
  expect(
    parsePluginMessage({ source: 'plugin', type: 'subdeck:ready', nonce: 'short' }),
  ).toBeNull();
  expect(parsePluginMessage({ source: 'plugin', type: 'subdeck:token-request' })).toBeNull();
  expect(
    parsePluginMessage({ source: 'plugin', type: 'subdeck:token-request', nonce: NONCE }),
  ).toBeNull();
  expect(
    parsePluginMessage({
      source: 'plugin',
      type: 'subdeck:token-request',
      nonce: NONCE,
      sessionKey: 'bad',
    }),
  ).toBeNull();
  expect(
    parsePluginMessage({ source: 'plugin', type: 'subdeck:theme-request', nonce: NONCE }),
  ).toBeNull();
  expect(parsePluginMessage({ source: 'other', type: 'subdeck:ready' })).toBeNull();
  expect(parsePluginMessage({ source: 'plugin', type: 'subdeck:evil' })).toBeNull();
  expect(parsePluginMessage(null)).toBeNull();
});

describe('plugin iframe 消息来源校验', () => {
  it('仅信任当前 iframe 窗口且 origin 为 opaque null', () => {
    const frameWindow = {};
    expect(isTrustedPluginMessageEvent({ source: frameWindow, origin: 'null' }, frameWindow)).toBe(
      true,
    );
    expect(
      isTrustedPluginMessageEvent(
        { source: frameWindow, origin: 'https://evil.example' },
        frameWindow,
      ),
    ).toBe(false);
    expect(isTrustedPluginMessageEvent({ source: {}, origin: 'null' }, frameWindow)).toBe(false);
    expect(isTrustedPluginMessageEvent({ source: frameWindow, origin: 'null' }, null)).toBe(false);
  });
});
