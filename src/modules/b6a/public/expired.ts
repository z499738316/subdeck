/*
 * 已到期订阅聚合的占位订阅（按 target 格式返回只含提示节点的合法内容）。
 * 不调用订阅引擎、不读写内容快照，也不代表任何真实节点；仅用于到期后提示客户端。
 */
export const EXPIRED_SUBSCRIPTION_NODE_NAME = '当前订阅已到期停止';

const SS_USERINFO = Buffer.from('aes-128-gcm:expired', 'utf8').toString('base64url');
const SS_URI = `ss://${SS_USERINFO}@127.0.0.1:1#${encodeURIComponent(EXPIRED_SUBSCRIPTION_NODE_NAME)}`;
const URI_LIST_BODY = `${SS_URI}\n`;
const BASE64_URI_LIST_BODY = Buffer.from(URI_LIST_BODY, 'utf8').toString('base64');

const CLASH_YAML_BODY = `proxies:
  - name: "${EXPIRED_SUBSCRIPTION_NODE_NAME}"
    type: socks5
    server: 127.0.0.1
    port: 1
`;
const JSON_BODY = `${JSON.stringify([
  {
    name: EXPIRED_SUBSCRIPTION_NODE_NAME,
    type: 'socks5',
    server: '127.0.0.1',
    port: 1,
  },
])}\n`;
const SINGBOX_BODY = `${JSON.stringify({
  outbounds: [
    {
      type: 'socks',
      tag: EXPIRED_SUBSCRIPTION_NODE_NAME,
      server: '127.0.0.1',
      server_port: 1,
    },
  ],
})}\n`;
const SURGE_BODY = `${EXPIRED_SUBSCRIPTION_NODE_NAME} = socks5, 127.0.0.1, 1, username=expired, password=expired\n`;
const LOON_BODY = `${EXPIRED_SUBSCRIPTION_NODE_NAME} = Socks5, 127.0.0.1, 1, expired, expired\n`;
const QX_BODY = `shadowsocks=127.0.0.1:1, method=aes-128-gcm, password=expired, tag=${EXPIRED_SUBSCRIPTION_NODE_NAME}\n`;

const BODIES: Readonly<Record<string, string>> = Object.freeze({
  mihomo: CLASH_YAML_BODY,
  stash: CLASH_YAML_BODY,
  egern: CLASH_YAML_BODY,
  json: JSON_BODY,
  singbox: SINGBOX_BODY,
  surge: SURGE_BODY,
  surgemac: SURGE_BODY,
  surfboard: SURGE_BODY,
  loon: LOON_BODY,
  quantumultx: QX_BODY,
  uri: URI_LIST_BODY,
  v2ray: BASE64_URI_LIST_BODY,
  shadowrocket: BASE64_URI_LIST_BODY,
  default: BASE64_URI_LIST_BODY,
});

export function buildExpiredSubscription(formatId: unknown): string {
  return BODIES[String(formatId || '')] || CLASH_YAML_BODY;
}
