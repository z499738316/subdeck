/*
 * 官方示例插件（dogfooding，冻结契约 §4.8）。
 * 只做纯字符串变换：仅 format=proxy-list 且 contentType=text/plain 时
 * 追加两条 example.com 占位规则；其余格式/内容类型原样返回。
 */
import type { PluginManifest, PluginOfficialExample } from './types.js';

const OFFICIAL_MANIFEST: PluginManifest = Object.freeze({
  id: 'rules-append-example',
  name: '规则追加示例',
  version: '1.0.0',
  apiVersion: 1,
  entry: 'index.mjs',
  description: '仅处理纯文本代理规则输出（proxy-list + text/plain），其他格式原样返回。',
  hook: 'rules.output.transform',
});

const OFFICIAL_SOURCE = `export default function transform(input) {
  if (input.format !== 'proxy-list' || input.contentType !== 'text/plain') {
    return input.content;
  }
  const rules = [
    'DOMAIN-SUFFIX,ads.example.com,REJECT',
    'DOMAIN-SUFFIX,track.example.com,REJECT',
  ];
  let base = String(input.content ?? '');
  if (base.length > 0 && !base.endsWith('\\n')) base += '\\n';
  const existing = new Set(base.split('\\n').map((line) => line.trim()));
  const additions = rules.filter((rule) => !existing.has(rule));
  if (additions.length === 0) return base;
  return base + additions.join('\\n') + '\\n';
}
`;

export function officialPluginExample(): PluginOfficialExample {
  return {
    manifest: { ...OFFICIAL_MANIFEST },
    source: OFFICIAL_SOURCE,
  };
}

export function officialPluginPackage(): { manifest: PluginManifest; source: string } {
  return officialPluginExample();
}
