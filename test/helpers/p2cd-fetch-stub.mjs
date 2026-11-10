// 测试进程 fetch 桩：只拦截合成测试域名，其余请求立即失败，避免测试触网。
// 通过 NODE_OPTIONS=--import 注入到临时子进程，生产代码不感知。
const STUB_ORIGIN = 'https://11.11.11.204';

function respond(body, status = 200, headers = { 'content-type': 'text/plain' }) {
  return new globalThis.Response(body, { status, headers });
}

globalThis.fetch = async (input, init = {}) => {
  let url;
  try {
    url = new globalThis.URL(typeof input === 'string' ? input : input?.url);
  } catch {
    return respond('', 400);
  }
  if (url.origin !== STUB_ORIGIN) {
    return respond('', 599);
  }
  void init;
  if (url.pathname === '/feed/rules.txt') {
    return respond('DOMAIN,feed.example,REJECT\n');
  }
  if (url.pathname === '/feed/fail') {
    return respond('upstream failure', 500);
  }
  if (url.pathname === '/feed/empty') {
    return respond('');
  }
  return respond('', 404);
};
