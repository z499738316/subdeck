/*
 * 对外订阅格式表（S4-10 从 src/aggregates.js 搬移，唯一定义）。
 * src/aggregates.js 从这里 import 并以同名再导出（getAggregateFormats /
 * resolveAggregateFormat 留在门面）；本目录只允许 src/aggregates.js 引用，
 * AGGREGATE_FORMATS 与 aggregateStats 同目录，避免双私有目录互引。
 */

export interface AggregateFormat {
  id: string;
  label: string;
  target: string;
  ext: string;
  contentType: string;
  description: string;
}

/**
 * 对外订阅格式。顺序与 Sub-Store 的「预览/拷贝订阅」保持一致。
 * - target 为 Sub-Store 的下载目标；
 * - 所有格式都原样输出 Sub-Store 内容，Sub-Deck 不注入规则或代理组。
 */
export const AGGREGATE_FORMATS: AggregateFormat[] = [
  {
    id: 'json',
    label: 'Plain JSON',
    target: 'JSON',
    ext: 'json',
    contentType: 'application/json; charset=utf-8',
    description: '节点对象数组，便于自行处理',
  },
  {
    id: 'stash',
    label: 'Stash',
    target: 'Stash',
    ext: 'yaml',
    contentType: 'text/yaml; charset=utf-8',
    description: 'Stash 配置',
  },
  {
    id: 'mihomo',
    label: 'Clash.Meta (mihomo)',
    target: 'ClashMeta',
    ext: 'yaml',
    contentType: 'text/yaml; charset=utf-8',
    description: 'Clash.Meta / mihomo 配置',
  },
  {
    id: 'surfboard',
    label: 'Surfboard',
    target: 'Surfboard',
    ext: 'conf',
    contentType: 'text/plain; charset=utf-8',
    description: 'Surfboard 配置',
  },
  {
    id: 'surge',
    label: 'Surge',
    target: 'Surge',
    ext: 'conf',
    contentType: 'text/plain; charset=utf-8',
    description: 'Surge 配置',
  },
  {
    id: 'surgemac',
    label: 'SurgeMac',
    target: 'SurgeMac',
    ext: 'conf',
    contentType: 'text/plain; charset=utf-8',
    description: 'SurgeMac 配置，必要时由 mihomo 接管不支持的协议',
  },
  {
    id: 'loon',
    label: 'Loon',
    target: 'Loon',
    ext: 'conf',
    contentType: 'text/plain; charset=utf-8',
    description: 'Loon 配置',
  },
  {
    id: 'egern',
    label: 'Egern',
    target: 'Egern',
    ext: 'yaml',
    contentType: 'text/yaml; charset=utf-8',
    description: 'Egern 配置',
  },
  {
    id: 'shadowrocket',
    label: 'Shadowrocket',
    // Shadowrocket 的订阅形态是 Base64 URI 列表；引擎的 V2Ray target 与其一致，
    // 原 Shadowrocket target 实际输出 Clash proxies YAML（2.44.2 实测）。
    target: 'V2Ray',
    ext: 'txt',
    contentType: 'text/plain; charset=utf-8',
    description: 'Base64 URI 列表',
  },
  {
    id: 'quantumultx',
    label: 'QX (Quantumult X)',
    target: 'QuantumultX',
    ext: 'conf',
    contentType: 'text/plain; charset=utf-8',
    description: 'Quantumult X 配置',
  },
  {
    id: 'singbox',
    label: 'sing-box',
    target: 'singbox',
    ext: 'json',
    contentType: 'application/json; charset=utf-8',
    description: 'sing-box 配置',
  },
  {
    id: 'v2ray',
    label: 'V2Ray',
    target: 'V2Ray',
    ext: 'txt',
    contentType: 'text/plain; charset=utf-8',
    description: 'Base64 编码的节点 URI 列表',
  },
  {
    id: 'uri',
    label: 'V2Ray URI',
    target: 'URI',
    ext: 'txt',
    contentType: 'text/plain; charset=utf-8',
    description: '逐行节点 URI',
  },
  {
    id: 'default',
    label: '通用订阅',
    target: '',
    ext: 'txt',
    contentType: 'text/plain; charset=utf-8',
    description: 'Sub-Store 默认输出，通常为 Base64 节点列表',
  },
];
