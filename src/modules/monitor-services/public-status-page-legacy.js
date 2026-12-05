/*
 * 旧 HTTP 门面：把旧 infra/crypto 的解密能力注入纯渲染模块。
 *
 * B4 起 `public-status-page.js` 只含纯规则（不 import 旧 crypto/store）；
 * 旧 HTTP 装配与旧测试通过本文件保持原有默认真实解密行为，3.0 新代码不得
 * 从本文件导入（避免递归 import 图命中旧 `infra/crypto.js`）。
 */
import { assertSecretKeyAvailable, decryptSecret } from '../../infra/crypto.js';
import { createMonitorStatusPageHandler as createPure } from './public-status-page.js';

export function createMonitorStatusPageHandler(deps = {}) {
  return createPure({
    ...deps,
    decryptToken:
      typeof deps.decryptToken === 'function'
        ? deps.decryptToken
        : (cipher) => {
            assertSecretKeyAvailable();
            return decryptSecret(cipher);
          },
  });
}
